import type { ReactElement, ReactNode } from 'react';
import { Icon } from './icon.js';
import { texts } from './texts.js';

/**
 * A table for figures and states. In a narrow place each row becomes a small block, in which every value says
 * its column. The roles are written out because a browser forgets them when the table is drawn that way.
 */
export function DataTable(props: {
  /** Read out, because a heading above usually says it. */
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: readonly {
    readonly key: string;
    /** One for each column. The first one names the row. */
    readonly cells: readonly ReactNode[];
    /** Something in this row is not as it should be. */
    readonly look?: boolean;
  }[];
}): ReactElement {
  const { name, columns, rows } = props;
  return (
    <div className="ui-measured">
      <table className="ui-table" role="table" aria-label={name}>
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th key={column} role="columnheader" scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map(({ key, cells, look = false }) => (
            <tr key={key} role="row">
              {cells.map((cell, at) => {
                const column = columns[at] ?? '';
                if (at > 0) {
                  return (
                    <td key={column} role="cell" data-column={column}>
                      {cell}
                    </td>
                  );
                }
                return (
                  <th key={column} role="rowheader" scope="row">
                    {look ? (
                      <>
                        <Icon name="warning" />
                        <span className="ui-unseen">{texts.needsLook}</span>{' '}
                      </>
                    ) : null}
                    {cell}
                  </th>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
