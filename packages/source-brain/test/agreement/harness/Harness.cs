// Asks Tamma's own code (and the Elsa it uses) about the agreement cases:
//   dotnet run -p:TammaRoot=<tamma> -- <tamma> <cases.json> <answers.json>
// The history and lock rules live in Tamma's tests (BrainFlowDefinitionFileTests), which cannot be
// called from here, so the two marked methods repeat them.
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Elsa.Workflows;
using Elsa.Workflows.Activities;
using Elsa.Workflows.Activities.Flowchart.Models;
using NJsonSchema;
using Tamma.ElsaServer.BrainFlows;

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
            bumps[Text(c!["name"])] = FlowBumpRules
                .Required(Flow(c["before"]), Flow(c["after"]), c["earlier"]!.AsArray().Select(Flow).ToList())
                .Required.ToString().ToLowerInvariant();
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

        var answers = new JsonObject { ["files"] = files, ["bumps"] = bumps, ["ranges"] = ranges, ["graphs"] = graphs, ["sets"] = sets };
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
