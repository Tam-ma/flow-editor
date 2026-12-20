import { type ReleaseCell, releaseMatrix } from "@flow-editor/core";
import { keyOf, nameOf, type Subject } from "./scope.ts";
import { doubtWords, needWords } from "./words.ts";

const CELLS: Record<ReleaseCell, { text: string; title: string }> = {
  runs: { text: "runs", title: "It has what this version needs" },
  no: { text: "no", title: "It does not have what this version needs" },
  unknown: { text: "not known", title: "What it needs, or what the release has, is not known" },
};

const NOT_KNOWN = "not known";

/** Which release of the product can run which version. */
export function Releases(props: { subject: Subject; product: string }) {
  const { subject } = props;
  const rows = subject.rows.filter((r) => r.state === "here");
  const matrix = releaseMatrix(rows, subject.versions.releases?.(subject.catalog) ?? null);
  const releases = matrix.known ? matrix.releases : [];
  return (
    <div className="v-releases" data-testid="releases">
      <p className="v-lead">
        {matrix.known
          ? `Each release of the ${matrix.product}, oldest first, and the versions it can run.`
          : `${props.product} gives no data about its releases, so which of them runs a version is not known. This is what each version needs.`}
      </p>
      <div className="v-table">
        <table>
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Needs</th>
              <th scope="col">Lowest release</th>
              {releases.map((r) => (
                <th key={r.version} scope="col" className="mono">
                  {r.version}
                  {r.building ? <span className="v-building"> not out yet</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const of = matrix.known ? matrix.rows[i] : undefined;
              const lowest = of?.lowest;
              const doubt = doubtWords(row.needs);
              return (
                <tr key={keyOf(row)}>
                  <th scope="row" className="mono">
                    {nameOf(subject, row)}
                  </th>
                  <td>
                    {needWords(row.needs) || NOT_KNOWN}
                    {doubt ? <p className="v-why warn">{doubt}</p> : null}
                  </td>
                  <td className={lowest ? "mono" : "muted"}>
                    {lowest === null ? "none yet" : (lowest ?? NOT_KNOWN)}
                  </td>
                  {of?.cells.map((c, k) => (
                    <td key={releases[k]?.version} className={`v-cell ${c}`} title={CELLS[c].title}>
                      {CELLS[c].text}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
