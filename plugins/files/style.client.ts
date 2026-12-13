export const styles = `
.agentic-files {container-type:inline-size;flex:none;overflow:hidden;border:1px solid #d9e3ef;border-radius:14px;background:#fff;color:#203454;font:13px/1.5 system-ui,sans-serif}
.agentic-files header,.agentic-files footer>div {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;color:#556887;font-size:12px}
.agentic-files header,.agentic-files footer {background:#f4f7fc;padding:13px 15px}
.agentic-files header strong {font-size:14px;color:#203454;overflow-wrap:anywhere}
.agentic-files p {margin:0;padding:12px;color:#556887}
.agentic-files p[role=alert] {color:#ad313b}
.agentic-files .af-scroll {max-height:46vh;overflow:auto}
.agentic-files table {width:100%;border-collapse:collapse;font-size:12px}
.agentic-files :is(th,td) {padding:9px 10px;white-space:nowrap;text-align:right;border-bottom:1px solid #edf1f6;color:#60718e}
.agentic-files th {position:sticky;top:0;background:white;font-weight:500;z-index:1}
.agentic-files :is(th,td):first-child {text-align:left;width:100%}
.agentic-files td:first-child {color:#203454}
.agentic-files label {display:flex;align-items:center;gap:7px;color:inherit;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.agentic-files label:has(input:enabled) {cursor:pointer}
.agentic-files svg,.agentic-files input.agentic-pick {flex:none;width:15px;height:15px;accent-color:#2454c7;padding:0;margin:0}
.agentic-files .agentic-in-chat {background:#eff6ff}
.agentic-files footer .af-chips {justify-content:flex-start;margin-top:10px}
.agentic-files button {cursor:pointer;font:inherit;border:0;border-radius:8px;background:#e1eaf9;color:#234a96;padding:5px 9px;overflow-wrap:anywhere}
.agentic-files button.agentic-add {background:#2454c7;color:white;padding:8px 12px}
.agentic-files button:disabled {opacity:.5;cursor:default}
.agentic-files button:enabled:hover {filter:brightness(.95)}
@container (max-width:420px) { .agentic-files :is(th,td):last-child {display:none} }
`
