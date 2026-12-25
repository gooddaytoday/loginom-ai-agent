/** The whole look of a dashboard page: light and dark by the window's theme, one column on a narrow window, print. */
export const dashboardPageCss = `
:root{color-scheme:light dark;--bg:#f5f6f7;--card:#fff;--ink:#191919;--soft:#5f6368;--line:#e7e7e7;--axis:#c2c2c2;--track:#eef1f4;--hover:#25272a0d;--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--neg:#ec4647;--warn:#fff4d6;--warn-ink:#5c4100}
@media (prefers-color-scheme:dark){:root{--bg:#0f0f0f;--card:#191919;--ink:#efefef;--soft:#a3a3a3;--line:#303030;--axis:#474747;--track:#262829;--hover:#ffffff12;--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;--neg:#eb6263;--warn:#33290f;--warn-ink:#f5d58a}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,"Segoe UI",Roboto,"Noto Sans",Arial,system-ui,sans-serif}
main{max-width:1120px;margin:auto;padding:32px 24px 40px;display:grid;grid-template-columns:minmax(0,1fr);gap:20px}
h1,h2,p,dl,dt,dd,figure{margin:0}
h1,h2,p,dt,dd b,small,th,td,li{unicode-bidi:isolate;overflow-wrap:anywhere}
h1{font-size:28px;line-height:1.2;font-weight:650;text-wrap:balance}
h2{font-size:16px;line-height:1.35;font-weight:600}
.sub{margin-top:6px;color:var(--soft)}
.lead{margin:12px 0 0;padding-left:20px;max-width:75ch}
.lead li+li{margin-top:4px}
.hint{font-size:13px;color:var(--soft)}
.none{padding:28px 0;text-align:center;color:var(--soft)}
.part{padding:8px 12px;border-radius:8px;background:var(--warn);color:var(--warn-ink);font-size:14px}
.card,.kpis>div{min-width:0;padding:18px 20px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.card{display:flex;flex-direction:column;gap:14px;container-type:inline-size}
.kpis{--k:var(--n);container-type:inline-size;display:grid;gap:16px;grid-template-columns:repeat(var(--n),minmax(0,1fr))}
.kpis dt{font-size:14px;color:var(--soft)}
.kpis dd{margin-top:6px;line-height:1.15}
.kpis b{display:block;font-size:20px;font-weight:650;overflow-wrap:break-word}
@supports (width:1cqi){.kpis b{font-size:clamp(12px,calc(((100cqi - (var(--k) - 1)*16px)/var(--k) - 42px)*1.65/var(--c)),28px)}}
.kpis small{display:block;margin-top:5px;font-size:13px;line-height:1.35;color:var(--soft)}
.charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
.charts>:last-child:nth-child(odd){grid-column:1/-1}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin:0;padding:0;list-style:none;font-size:14px}
.legend i{display:inline-block;width:12px;height:12px;margin-right:7px;border-radius:3px;vertical-align:-1px}
.c1{background:var(--s1)}.c2{background:var(--s2)}.c3{background:var(--s3)}.c4{background:var(--s4)}.neg{background:var(--neg)}.rest{background:var(--axis)}
.bars{display:grid;gap:12px;font-size:14px}
.bars>div{display:grid;grid-template-columns:min(34%,260px) minmax(0,1fr);gap:4px 14px;align-items:center}
.bars dd{display:grid;grid-template-columns:minmax(0,1fr) var(--v);gap:2px 10px;align-items:center}
.bars span{position:relative;height:16px}
.bars .many{height:11px}
.bars i{position:absolute;top:0;bottom:0;min-width:2px;border-radius:0 4px 4px 0}
.bars i.neg,.bars i.left{border-radius:4px 0 0 4px}
.bars .zero::before{content:"";position:absolute;inset:-6px auto -6px var(--z);border-left:1px solid var(--axis)}
.bars .whole{border-radius:0 4px 4px 0;background:var(--track)}
.bars b{font-weight:400;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.bars dd:hover i{filter:brightness(1.12)}
.one{display:flex;flex-wrap:wrap;gap:8px 32px;padding:6px 0}
.one b{display:block;font-size:26px;line-height:1.2;font-weight:650}
.one small{font-size:14px;color:var(--soft)}
.plot{position:relative;height:240px;margin:8px 26px 24px var(--g)}
.plot>*{position:absolute}
.plot svg{inset:0;width:100%;height:100%;overflow:visible}
.plot path{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.plot .c1{stroke:var(--s1)}.plot .c2{stroke:var(--s2)}.plot .c3{stroke:var(--s3)}.plot .c4{stroke:var(--s4)}
.tick{left:0;right:0;border-top:1px solid var(--line)}
.tick.base{border-color:var(--axis)}
.tick span,.x{font-size:12px;line-height:16px;color:var(--soft);white-space:nowrap}
.tick span{position:absolute;right:100%;top:-8px;padding-right:8px;font-variant-numeric:tabular-nums}
.x{top:calc(100% + 7px);transform:translateX(-50%)}
.dot{width:12px;height:12px;margin:-6px;border:2px solid var(--card);border-radius:50%}
.band{top:0;bottom:-24px}
.band:hover{background:linear-gradient(var(--axis),var(--axis)) var(--at) 0/1px calc(100% - 24px) no-repeat}
.tip{display:none;position:absolute;top:0;left:calc(var(--at) + 10px);z-index:1;width:max-content;max-width:240px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);box-shadow:0 4px 16px #0003;font-size:13px}
.tip.back{left:auto;right:calc(100% - var(--at) + 10px)}
.band:hover .tip{display:block}
.tip p{color:var(--soft)}
.tip i{display:inline-block;width:12px;height:3px;margin-right:7px;border-radius:2px;vertical-align:3px}
.tip b{font-weight:600}
details{font-size:14px}
summary{width:max-content;color:var(--soft);cursor:pointer}
details[open] summary{margin-bottom:8px}
.scroll{--shade:color-mix(in srgb,var(--ink) 24%,transparent);overflow:auto;max-height:560px;scrollbar-width:thin;background:linear-gradient(to right,var(--card) 40%,transparent) left/36px 100% no-repeat local,linear-gradient(to left,var(--card) 40%,transparent) right/36px 100% no-repeat local,linear-gradient(to right,var(--shade),transparent) left/12px 100% no-repeat scroll,linear-gradient(to left,var(--shade),transparent) right/12px 100% no-repeat scroll}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:8px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
th{position:sticky;top:0;background:var(--card);color:var(--soft);font-weight:500;overflow-wrap:break-word}
td{white-space:nowrap}
.t{min-width:130px;max-width:360px;white-space:normal}
tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--hover)}
th:first-child,td:first-child{padding-left:0}
th:last-child,td:last-child{padding-right:0}
.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
@container (max-width:719px){.wide{display:none}}
@container (max-width:479px){.mid{display:none}.bars>div{grid-template-columns:minmax(0,1fr)}}
@media (max-width:900px){.kpis{--k:min(var(--n),2);grid-template-columns:repeat(min(var(--n),2),minmax(0,1fr))}.kpis>:last-child:nth-child(odd){grid-column:1/-1}}
@media (max-width:760px){.charts{grid-template-columns:minmax(0,1fr)}}
@media (max-width:560px){main{padding:20px 14px 28px;gap:14px}h1{font-size:22px}.kpis{gap:10px}.kpis>div,.card{padding:14px}@supports (width:1cqi){.kpis b{font-size:clamp(12px,calc(((100cqi - (var(--k) - 1)*10px)/var(--k) - 30px)*1.65/var(--c)),21px)}}.charts{gap:14px}.plot{height:210px}}
@media print{:root{color-scheme:light;--bg:#fff;--card:#fff;--ink:#191919;--soft:#5f6368;--line:#e7e7e7;--axis:#c2c2c2;--track:#eef1f4;--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--neg:#ec4647;--warn:#fff4d6;--warn-ink:#5c4100}*{print-color-adjust:exact}main{max-width:none;padding:0}.card,.kpis>div{break-inside:avoid}.card.long{break-inside:auto}tr{break-inside:avoid}.scroll{overflow:visible;max-height:none}th{position:static}.same,.band{display:none}.more::details-content{content-visibility:visible;display:block}}
`.trim()
