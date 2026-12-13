export const css = `
.wf { flex:none; container-type:inline-size; background:white; color:#203454; border:1px solid #d9e3ef; border-radius:18px; overflow:hidden; font:14px/1.4 system-ui,sans-serif; font-variant-numeric:tabular-nums; text-align:left; box-shadow:0 6px 24px #213a6510 }
.wf * {box-sizing:border-box}
.wf .wf-hero {position:relative;isolation:isolate;padding:20px 22px;color:white;background:linear-gradient(125deg,#235798,#538cdb 60%,#99c6f2)}
.wf .wf-rain,.wf .wf-storm,.wf .wf-cloud,.wf .wf-fog {background:linear-gradient(125deg,#293f68,#5377aa 66%,#95b0d3)}
.wf-sky {width:31%;max-width:152px;position:absolute;right:5%;top:8%;z-index:-1;filter:drop-shadow(0 8px 10px #0c2f6225)}
.wf-hills {position:absolute;inset:auto 0 0;width:100%;height:45%;z-index:-2}
.wf-place {font-size:21px;font-weight:650;max-width:70%;overflow-wrap:anywhere}
.wf-place small {display:inline-block;font-size:10px;border:1px solid #ffffff70;padding:2px 5px;border-radius:5px;vertical-align:middle}
.wf-date,.wf-metrics {font-size:12px;margin-top:4px;color:#f2f7ff}
.wf-temp {margin:12px 0 10px;line-height:1.2}
.wf-temp b {font-size:46px;letter-spacing:-2px;font-weight:550}
.wf-temp span {font-size:24px;color:#dfecff}
.wf-temp strong {font-weight:500;margin-left:6px}
.wf-metrics,.wf-caption,.wf footer {display:flex;align-items:center;gap:12px}
.wf-metrics span+span {padding-left:12px;border-left:1px solid #ffffff66}
.wf-days {padding:12px}
.wf-caption,.wf footer {justify-content:space-between;color:#65728b;font-size:12px}
.wf-caption {padding:2px 10px 9px}
.wf-caption strong {color:#273952;font-size:14px}
.wf button.wf-row {width:100%;border:0;background:transparent;display:grid;grid-template-columns:32px 42px 28px 62px 34px 1fr 36px;gap:5px;align-items:center;padding:6px 10px;text-align:left;font:inherit;font-size:13px;color:#293d5d;cursor:pointer;border-radius:9px}
.wf button.wf-row:hover {background:#f3f6fc}
.wf button.wf-row[aria-pressed=true] {color:#194fbe;background:#eaf2ff}
.wf-row span:nth-child(2),.wf-low {font-size:12px;color:#65758e}
.wf-icon {width:28px;height:28px}
.wf-low,.wf-row strong:last-child {text-align:right}
.wf-track {position:relative;height:5px;border-radius:6px;background:#e3eaf4}
.wf-track i {position:absolute;top:0;height:100%;border-radius:6px;background:linear-gradient(90deg,#6daaf7,#f3c269);min-width:3px}
.wf footer {border-top:1px solid #edf1f6;padding:12px 18px;line-height:1.6;font-size:11px}
.wf footer a {color:#49678e;text-decoration:none}
.wf button.wf-add {background:#265bcb;color:white;cursor:pointer;padding:9px 12px;border-radius:9px;font-size:13px;white-space:nowrap;border:0}
.wf button.wf-add:hover {background:#194cae}
.wf p[role=alert] {margin:0;padding:0 14px 12px;color:#ae3740}
@container (max-width:390px) {
 .wf .wf-hero {padding:16px}
 .wf-days {padding:9px 6px}
 .wf button.wf-row {grid-template-columns:30px 36px 24px 29px 1fr 32px;gap:4px;padding:5px 7px;font-size:12px}
 .wf-row .wf-condition {display:none}
 .wf footer {padding:10px;gap:5px}
 .wf-temp b {font-size:38px}
 .wf-temp span {font-size:19px}
 .wf-icon {width:24px;height:24px}
 .wf-metrics {gap:7px;font-size:11px}
 .wf-metrics span+span {padding-left:7px}
 .wf button.wf-add {font-size:12px;padding:8px}
}
`
