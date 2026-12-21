// SPEC: _spec/ml-architecture-series.puml
import type { Coverage, TrainingHealth } from "./training-health";

const percent = (n: number, total: number) => total ? (100 * n / total).toFixed(1) + "%" : "—";
const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(1);

function bar(label: string, n: number, total: number, color = "var(--teal)") {
  return `<div class="bar"><span>${label}</span><b>${n} / ${total}</b><strong>${percent(n, total)}</strong>
    <div class="track"><div style="width:${total ? n / total * 100 : 0}%;background:${color}"></div></div></div>`;
}

function coverage(label: string, counts: Coverage) {
  return `<h3>${label}</h3>
    ${bar("Original pool", counts.original, counts.decisions, "var(--slate)")}
    ${bar("Expanded pool", counts.expanded, counts.decisions)}
    <p>${counts.injected} added for supervision · ${counts.excluded} excluded from fitting</p>`;
}

function lossChart(health: TrainingHealth) {
  const { epochs, finalLoss } = health;
  if (!epochs.length) return "<p>Waiting for the first epoch</p>";
  const max = Math.max(...epochs.flatMap(epoch => [epoch.loss, epoch.validationLoss]), ...finalLoss, 0.001);
  const column = (value: number, label: string, color: string) =>
    `<span title="${label} ${value.toFixed(3)}" style="height:${100 * value / max}%;background:${color}"></span>`;
  const columns = epochs.map(({ loss, validationLoss }, i) =>
    `<div class="epoch">${column(loss, "Training", "var(--teal)")}${column(validationLoss, "Validation", "var(--amber)")}
      ${finalLoss[i] == null ? "" : column(finalLoss[i]!, "All games", "var(--slate)")}<small>${i + 1}</small></div>`).join("");
  const rows = epochs.map(({ loss, validationLoss }, i) =>
    `<tr><td>${i + 1}</td><td>${loss.toFixed(3)}</td><td>${validationLoss.toFixed(3)}</td><td>${finalLoss[i]?.toFixed(3) ?? "—"}</td></tr>`).join("");
  return `<p>Cross-entropy by epoch · lower is better</p>
    <div class="legend"><span>Training</span><span>Validation</span><span>All games</span></div>
    <div class="plot" aria-hidden="true">${columns}</div>
    <details><summary>Loss values</summary><table><thead><tr><th>Epoch</th><th>Train</th><th>Validation</th><th>All games</th></tr></thead>
    <tbody>${rows}</tbody></table></details>`;
}

function arenaResult(health: TrainingHealth) {
  const result = health.arena;
  if (!health.requestedPairs) return "<p>Skipped for this run</p>";
  if (!result) return bar("Opening pairs", health.completedPairs, health.requestedPairs);
  const estimate = result.elo == null ? "Unrated" : signed(result.elo) + " Elo";
  return `<div class="result">${estimate} <span>${result.decision}</span></div>
    ${result.ci ? `<p>95% paired interval · ${result.ci.map(signed).join(" to ")} Elo</p>` : ""}
    <h3>${result.wins} wins · ${result.draws} draws · ${result.losses} losses</h3>
    <p>${result.pairs} opening pairs · ${result.aborts} aborts · ${result.fallbacks} fallbacks</p>
    <p>Candidate planning time at p95 · ${result.p95Ms?.toFixed(1) ?? "—"} ms</p>`;
}

export function renderHealth(health: TrainingHealth) {
  const { player, opponent, validation, verifiedGames, holdoutGames } = health;
  const latest = health.epochs.at(-1);
  const decisions = player.decisions + opponent.decisions;
  const refresh = health.status === "running" ? '<meta http-equiv="refresh" content="5">' : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh}<title>StarChess · Training health</title>
<style>
:root{--ink:#142c38;--slate:#607388;--teal:#007f74;--amber:#cc741e;--line:#d8e1e4}
*{box-sizing:border-box}body{margin:0;background:#f2f5f5;color:var(--ink);font:15px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1080px;margin:auto;padding:36px 24px}header,.bar,.grid,.stats{display:grid;gap:16px}
header{grid-template-columns:1fr auto;align-items:end;margin-bottom:24px}
h1,h2,h3,p{margin:0}h1{font-size:34px;letter-spacing:-1px}h2{font-size:19px;margin-bottom:12px}h3{font-size:15px;margin-top:18px}
p,small,summary{color:#506574;font-size:13px}p{margin-top:8px}
header small{letter-spacing:2px;font-weight:750;color:var(--teal)}header div:last-child{text-align:right}
.stats{grid-template-columns:repeat(4,1fr);background:var(--ink);color:white;border-radius:12px;padding:20px 24px;margin-bottom:16px}
.stats b{display:block;font-size:26px}.stats small{color:#ccdadd}
.grid{grid-template-columns:1fr 1fr}section{background:white;border:1px solid var(--line);border-radius:12px;padding:22px;min-width:0}
.bar{grid-template-columns:1fr auto 65px;gap:5px 8px;font-size:14px;margin-top:12px;align-items:center}
.bar b{font-weight:500;color:#506574}.bar strong{text-align:right}
.track{grid-column:1/-1;background:#e6ecee;height:8px;border-radius:2px;overflow:hidden}.track div{height:100%}
.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;margin:18px 0}
.legend span:before{content:"";display:inline-block;width:9px;height:9px;margin-right:5px;background:var(--teal)}
.legend span:nth-child(2):before{background:var(--amber)}.legend span:last-child:before{background:var(--slate)}
.plot{display:flex;height:130px;gap:3%;border-bottom:1px solid var(--line);margin:8px 0 34px;background:repeating-linear-gradient(0deg,#edf1f3 0 1px,transparent 1px 25%)}
.epoch{flex:1;position:relative;display:flex;gap:2px;align-items:end;justify-content:center}
.epoch span{flex:1;max-width:14px;border-radius:2px 2px 0 0}.epoch small{position:absolute;top:104%}
summary{cursor:pointer;text-decoration:underline}table{width:100%;text-align:right;font-size:13px}
.result{font-size:30px;font-weight:700}.result span{font-weight:500;font-size:16px}
footer{margin-top:20px;color:#506574;font:12px monospace;overflow-wrap:anywhere}
@media(max-width:720px){main{padding:20px 12px}.grid,header{grid-template-columns:1fr}.stats{grid-template-columns:1fr 1fr}header div:last-child{text-align:left}section{padding:16px}}
</style></head><body><main><header>
<div><small>STARCHESS / ML ADJUTANT</small><h1>Training health</h1></div>
<div><b>${Bun.escapeHTML(health.stage)}</b>${health.failure ? `<p role="alert">${Bun.escapeHTML(health.failure)}</p>` : ""}
<p>${health.startedAt.slice(0, 19).replace("T", " ")} UTC · ${health.elapsedSeconds}s elapsed</p></div></header>
<div class="stats">
<div><small>Verified games</small><b>${verifiedGames} / ${health.inputGames - health.draws - health.duplicates}</b></div>
<div><small>Winner decisions</small><b>${decisions}</b></div>
<div><small>Natural coverage</small><b>${percent(player.expanded + opponent.expanded, decisions)}</b></div>
<div><small>Added for supervision</small><b>${player.injected + opponent.injected}</b></div></div>
<div class="grid">
<section><h2>Winner plans generated</h2><p>Exact matches before adding any recorded plan</p>
${coverage("Player wins", player)}${coverage("Opponent wins", opponent)}</section>
<section><h2>Learning curve</h2>${lossChart(health)}
${latest ? `<h3>Held-out ranking · epoch ${health.epochs.length}</h3>
${bar("Top pick · natural", latest.naturalHits, latest.naturalCount)}
${bar("Top pick · added", latest.injectedHits, latest.injectedCount, "var(--amber)")}` : ""}</section>
<section><h2>Held-out play</h2>
${validation ? `<p>Latest ${holdoutGames} games · trained on the first ${verifiedGames - holdoutGames} · no added plans</p>
${bar("Winner plan generated", validation.proposed, validation.decisions)}
${bar("Scored in search", validation.scored, validation.decisions)}
${bar("Chosen in play", validation.selected, validation.decisions)}
<p>Frozen weights selected ${validation.originalSelected} with the original pool and ${validation.expandedFrozenSelected} with the expanded pool.</p>` : "<p>Waiting for the held-out check</p>"}</section>
<section><h2>Arena vs frozen Adjutant</h2>${arenaResult(health)}</section></div>
<footer>${health.automaticEvents} automatic events · ${health.draws} draws skipped · ${health.duplicates} duplicate games skipped
<br>Baseline ${health.parentModelId.slice(0, 12)} · Candidate ${health.modelId?.slice(0, 12) ?? "pending"} · Input ${health.sourceSha256.slice(0, 12)}</footer>
</main></body></html>`;
}
