import type * as Y from "yjs";
import { addTable, cellName, type SourceTable, setCell } from "../shared/deck";

export function TablesPanel({
  doc,
  tables,
}: {
  doc: Y.Doc;
  tables: SourceTable[];
}) {
  return (
    <section className="panel tables">
      <h3>Source tables</h3>
      {tables.map((table) => (
        <div key={table.id} className="table">
          <div className="table-name">{table.name}</div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th />
                  {table.cells[0]?.map((_, c) => (
                    <th key={c}>{cellName(0, c).replace(/\d+/, "")}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.cells.map((row, r) => (
                  <tr key={r}>
                    <th>{r + 1}</th>
                    {row.map((value, c) => (
                      <td key={c}>
                        <input
                          aria-label={`${table.name} ${cellName(r, c)}`}
                          className={r === 0 ? "header" : ""}
                          value={value}
                          onChange={(e) =>
                            setCell(doc, table.id, r, c, e.target.value)
                          }
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <button onClick={() => setCell(doc, table.id, table.rows, 0, "")}>
              + Row
            </button>
            <button onClick={() => setCell(doc, table.id, 0, table.cols, "")}>
              + Column
            </button>
          </div>
        </div>
      ))}
      <button
        onClick={() =>
          addTable(doc, `Table ${tables.length + 1}`, [
            ["Metric", "Value"],
            ["", ""],
          ])
        }
      >
        + Table
      </button>
    </section>
  );
}
