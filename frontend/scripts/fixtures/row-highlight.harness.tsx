// Browser harness for scripts/row-highlight.browser.test.mjs: the REAL RowHighlight (mounted once, as the (auth)
// layout does) and the REAL app CSS, over sample tables — a plain list, a list whose row has its own red tint and a
// click handler that stops propagation, a date-picker-like table, an opted-out table, a row a screen highlights
// itself (aria-selected), a header row and a lone "No data" row. React StrictMode, as next dev.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { RowHighlight } from "@/components/layout/row-highlight";

function Rows({ id, n }: { id: string; n: number }) {
  return (
    <table data-table={id}>
      <thead><tr data-row={`${id}-head`}><th>No</th><th>Name</th></tr></thead>
      <tbody>
        {Array.from({ length: n }, (_, i) => (
          <tr key={i} data-row={`${id}-${i + 1}`}><td>{i + 1}</td><td>Row {i + 1} <input aria-label={`${id} input ${i + 1}`} /></td></tr>
        ))}
      </tbody>
    </table>
  );
}

function App() {
  const [clicks, setClicks] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  return (
    <div style={{ padding: 16 }}>
      <Rows id="a" n={3} />
      <Rows id="b" n={2} />
      <table data-table="red">
        <tbody>
          <tr data-row="red-1" className="bg-red-50" onClick={(e) => { e.stopPropagation(); setClicks((c) => c + 1); }}><td>1</td><td>Overdue</td></tr>
          <tr data-row="red-2"><td>2</td><td>On time</td></tr>
        </tbody>
      </table>
      <span data-clicks>{clicks}</span>
      <div className="rdp-root"><table><tbody><tr data-row="cal-1"><td>1</td><td>2</td></tr></tbody></table></div>
      <div data-no-row-highlight><table><tbody><tr data-row="opt-1"><td>x</td><td>y</td></tr></tbody></table></div>
      <table><tbody>
        {["s1", "s2"].map((k) => <tr key={k} data-row={k} aria-selected={pick === k} onClick={() => setPick(k)}><td>{k}</td><td>own</td></tr>)}
      </tbody></table>
      <table><tbody><tr data-row="empty"><td colSpan={3}>No data</td></tr></tbody></table>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RowHighlight />
    <App />
  </StrictMode>,
);
