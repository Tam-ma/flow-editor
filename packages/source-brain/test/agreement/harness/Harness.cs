// Asks Tamma's own code (and the Elsa it uses) about the agreement cases:
//   dotnet run -p:TammaRoot=<tamma> -- <tamma> <cases.json> <answers.json>
// The history and lock rules, and the walk over a file's activities, live in Tamma's tests
// (BrainFlowDefinitionFileTests), which cannot be called from here, so the marked methods repeat them.
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Elsa.Extensions;
using Elsa.Workflows;
using Elsa.Workflows.Activities;
using Elsa.Workflows.Activities.Flowchart.Models;
using Elsa.Workflows.Attributes;
using Elsa.Workflows.Management;
using Elsa.Workflows.Models;
using Elsa.Workflows.Runtime;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using NJsonSchema;
using Tamma.ElsaServer.BrainFlows;

/// <summary>Keeps the number Elsa gives it.</summary>
[Activity("Probe", "Probe")]
public class NumberProbe : CodeActivity
{
    public Input<int> Number { get; set; } = default!;
    public static int? Read;
    protected override void Execute(ActivityExecutionContext context) => Read = context.Get(Number);
}

public static class Harness
{
    public static async Task<int> Main(string[] args)
    {
        var schema = await JsonSchema.FromFileAsync(
            Path.Combine(args[0], "apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json"));
        var cases = JsonNode.Parse(await File.ReadAllTextAsync(args[1]))!;
        var services = BrainFlowLoader.PrivateServices();
        string Text(JsonNode? n) => n!.GetValue<string>();

        var files = new JsonObject();
        foreach (var c in cases["files"]!.AsArray())
        {
            var text = Text(c!["text"]);
            var parsed = Try(() => Parse(text, Text(c["path"])));
            var valid = Try(() => schema.Validate(text).Count == 0 ? "" : null);
            var loads = parsed is not null && Try(() => BrainFlowLoader.Load(parsed, services)) is not null;
            files[Text(c["name"])] = new JsonObject { ["parses"] = parsed is not null, ["valid"] = valid is not null, ["loads"] = loads };
        }

        var bumps = new JsonObject();
        foreach (var c in cases["bumps"]!.AsArray())
        {
            BrainFlowFile Flow(JsonNode? n) => Parse(Text(n), null);
            bumps[Text(c!["name"])] = Try(() => FlowBumpRules
                .Required(Flow(c["before"]), Flow(c["after"]), c["earlier"]!.AsArray().Select(Flow).ToList())
                .Required.ToString().ToLowerInvariant()) ?? "throws";
        }

        var ranges = new JsonArray();
        foreach (var c in cases["ranges"]!.AsArray())
            ranges.Add(FlowSemVer.TryParse(Text(c!["version"]), out var v)
                && FlowVersionRange.TryParse(Text(c["range"]), out var r) && r.Matches(v));

        var graphs = new JsonObject();
        foreach (var c in cases["graphs"]!.AsArray())
        {
            var steps = new Dictionary<string, IActivity>();
            IActivity Step(string id) => steps.TryGetValue(id, out var a) ? a : steps[id] = new Sequence { Id = id };
            var root = Step(Text(c!["entry"]));
            var connections = c["edges"]!.AsArray()
                .Select(e => new Connection(Step(Text(e![0])), Step(Text(e[1])))).ToList();
            var graph = new FlowGraph(connections, root);
            var refused = connections
                .Where(x => graph.IsBackwardConnection(x, out var ok) && !ok)
                .Select(x => $"{x.Source.Activity.Id} {x.Target.Activity.Id}")
                .Order(StringComparer.Ordinal);
            graphs[Text(c["name"])] = new JsonArray(refused.Select(x => (JsonNode)x).ToArray());
        }

        var sets = new JsonObject();
        foreach (var c in cases["sets"]!.AsArray())
        {
            var all = c!["files"]!.AsArray().Select(f => Parse(Text(f!["text"]), Text(f["path"]))).ToList();
            var locked = c["lock"]!.AsObject().ToDictionary(
                kv => kv.Key,
                kv => Text(kv.Value) == "\0hash" ? all.FirstOrDefault(f => f.Key == kv.Key)?.Sha256 ?? "" : Text(kv.Value));
            sets[Text(c["name"])] = new JsonObject
            {
                ["history"] = HistoryHolds(all),
                ["lock"] = LockHolds(all, locked),
                ["subflows"] = all.All(f => f.Subflows.All(s => all.Any(o => o.FlowId == s.Key && s.Value.Matches(o.Version)))),
            };
        }

        var walks = new JsonObject();
        foreach (var c in cases["walks"]!.AsArray())
        {
            var found = new List<string>();
            Walk(JsonNode.Parse(Text(c!["text"]))?["root"], found);
            walks[Text(c["name"])] = new JsonArray(found.Order(StringComparer.Ordinal).Select(x => (JsonNode)x).ToArray());
        }

        var answers = new JsonObject
        {
            ["files"] = files, ["bumps"] = bumps, ["ranges"] = ranges, ["graphs"] = graphs, ["sets"] = sets,
            ["walks"] = walks, ["numbers"] = await Numbers(cases["numbers"]!.AsArray()),
        };
        var options = new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        await File.WriteAllTextAsync(args[2], answers.ToJsonString(options));
        return 0;
    }

    private static BrainFlowFile Parse(string text, string? path) => BrainFlowCatalog.Parse(text, path);

    private static T? Try<T>(Func<T> f) where T : class?
    {
        try { return f(); }
        catch (Exception) { return null; }
    }

    /// <summary>What an Int32 input reads from a variable, by running Elsa: a number, or null when the run stops or the file does not load.</summary>
    private static async Task<JsonArray> Numbers(JsonArray cases)
    {
        var collection = new ServiceCollection();
        collection.AddLogging();
        collection.AddSingleton<IConfiguration>(new ConfigurationBuilder().Build());
        collection.AddElsa(elsa =>
        {
            elsa.UseWorkflowManagement();
            elsa.UseWorkflowRuntime();
            elsa.AddActivitiesFrom<NumberProbe>();
        });
        await using var services = collection.BuildServiceProvider();
        await services.GetRequiredService<IRegistriesPopulator>().PopulateAsync(CancellationToken.None);
        var read = new JsonArray();
        foreach (var c in cases)
        {
            var flow = new JsonObject
            {
                ["definitionId"] = "p", ["name"] = "p", ["version"] = 1,
                ["variables"] = new JsonArray(c!["variable"]!.DeepClone()),
                ["root"] = new JsonObject
                {
                    ["id"] = "C", ["nodeId"] = "C", ["type"] = "Elsa.Flowchart", ["version"] = 1, ["connections"] = new JsonArray(),
                    ["activities"] = new JsonArray(new JsonObject
                    {
                        ["id"] = "A", ["nodeId"] = "C:A", ["type"] = "Probe.NumberProbe", ["version"] = 1,
                        ["number"] = new JsonObject { ["typeName"] = "Int32", ["expression"] = c["expression"]!.DeepClone() },
                    }),
                },
            };
            NumberProbe.Read = null;
            using var scope = services.CreateScope();
            var workflow = Try(() => scope.ServiceProvider.GetRequiredService<IWorkflowSerializer>().Deserialize(flow.ToJsonString()));
            if (workflow is not null) await scope.ServiceProvider.GetRequiredService<IWorkflowRunner>().RunAsync(workflow);
            read.Add(NumberProbe.Read);
        }
        return read;
    }

    // BrainFlowDefinitionFileTests.ActivitiesWithInputs, each as "<type> <input>,<input>"
    private static void Walk(JsonNode? node, List<string> found)
    {
        switch (node)
        {
            case JsonObject o:
                if (o["type"] is JsonValue t && t.TryGetValue<string>(out var type) && o.ContainsKey("id"))
                    found.Add($"{type} {string.Join(",", o.Where(kv => kv.Value is JsonObject v && v.ContainsKey("expression")).Select(kv => kv.Key))}");
                foreach (var (_, child) in o) Walk(child, found);
                break;
            case JsonArray a:
                foreach (var child in a) Walk(child, found);
                break;
        }
    }

    // Each_flow_history_is_linear_and_every_change_has_the_bump_it_needs
    private static bool HistoryHolds(IEnumerable<BrainFlowFile> files)
    {
        foreach (var group in files.GroupBy(f => f.FlowId))
        {
            var versions = group.OrderBy(f => f.Version).ToList();
            for (var i = 0; i < versions.Count; i++)
            {
                if (versions[i].ElsaVersion != i + 1) return false;
                if (i == 0) continue;
                var verdict = FlowBumpRules.Required(versions[i - 1], versions[i], versions.Take(i - 1));
                if (versions[i - 1].Version.BumpTo(versions[i].Version) < verdict.Required) return false;
                if (verdict.Required == FlowBump.None) return false;
            }
        }
        return true;
    }

    // Published_versions_are_immutable
    private static bool LockHolds(IReadOnlyList<BrainFlowFile> files, IReadOnlyDictionary<string, string> locked)
    {
        var current = files.ToDictionary(f => f.Key, f => f.Sha256);
        return locked.All(kv => current.TryGetValue(kv.Key, out var sha) && sha == kv.Value)
            && current.Keys.All(locked.ContainsKey);
    }
}
