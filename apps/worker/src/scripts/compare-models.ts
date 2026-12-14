/**
 * Model comparison: replays real, recorded AI requests against several models so you can
 * pick the best model per job by blind quality score and real cost, not by brand.
 *
 *   1. Record:  set AI_CAPTURE_DIR=./ai-capture on the worker and let it run normally.
 *               Every AI request (not the answer) is appended to ai-capture/requests.jsonl.
 *   2. Plan:    tsx src/scripts/compare-models.ts run --models openai:gpt-6.1-terra,anthropic:claude-sonnet-5-5,gemini:<model>
 *               Without --yes this only prints how many calls it would make and the worst-case cost.
 *   3. Run:     add --yes --max-usd 2   (stops before any call that could exceed the cap)
 *   4. Score:   open <out>/review.html, score each answer 1-5 without knowing which model wrote it,
 *               click "Download scores" and save scores.json into <out>.
 *   5. Report:  tsx src/scripts/compare-models.ts report --out <out>
 *
 * The captured file and the output contain prospect data: keep them out of git and delete them after.
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createLiveProvider, costUsd, estimateTokens, parseModelRef, UnknownModelPriceError, worstCaseCostUsd } from '@appzeto/ai';
import { SETTINGS } from '@appzeto/shared';

interface Captured {
  operation: string;
  instructions: string;
  input: string;
  images: { url: string; detail?: 'low' | 'high' | 'auto' }[];
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
  temperature?: number;
}

interface Attempt {
  task: number;
  model: string;
  label: string;
  ok: boolean;
  output?: unknown;
  error?: string;
  latencyMs: number;
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
}

const DEFAULT_PLAN: Record<string, number> = { 'outreach.first': 20, 'conversation.reply': 20, 'research.profile': 50 };

function args() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opts: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) continue;
    const next = rest[i + 1];
    if (next && !next.startsWith('--')) {
      opts[a.slice(2)] = next;
      i++;
    } else opts[a.slice(2)] = true;
  }
  return { cmd, opts };
}

function loadPricing(file?: string): Record<string, { input: number; cachedInput: number; output: number }> {
  const defaults = SETTINGS['ai.modelPricing'].default as Record<string, { input: number; cachedInput: number; output: number }>;
  if (!file) return defaults;
  return { ...defaults, ...JSON.parse(readFileSync(file, 'utf8')) };
}

/** Pick tasks: up to N per operation, spread across the capture rather than the first N. */
function selectTasks(all: Captured[], plan: Record<string, number>): Captured[] {
  const out: Captured[] = [];
  for (const [op, n] of Object.entries(plan)) {
    const pool = all.filter((c) => c.operation === op || c.operation === `${op}.retry`);
    const step = Math.max(1, Math.floor(pool.length / n));
    for (let i = 0; i < pool.length && out.filter((t) => t.operation === pool[i]!.operation).length < n; i += step) out.push(pool[i]!);
  }
  return out;
}

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomBytes(4).readUInt32BE() % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

async function run(opts: Record<string, string | true>) {
  const models = String(opts.models ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (models.length < 2) throw new Error('Give at least two models: --models openai:<model>,anthropic:<model>');
  const capture = String(opts.capture ?? path.join(process.env.AI_CAPTURE_DIR || './ai-capture', 'requests.jsonl'));
  if (!existsSync(capture)) throw new Error(`No capture at ${capture}. Set AI_CAPTURE_DIR on the worker and let it run first.`);
  const out = String(opts.out ?? `./model-comparison-${new Date().toISOString().slice(0, 10)}`);
  const plan = opts.plan ? (JSON.parse(String(opts.plan)) as Record<string, number>) : DEFAULT_PLAN;
  const maxUsd = Number(opts['max-usd'] ?? 2);
  const pricing = loadPricing(opts.pricing ? String(opts.pricing) : undefined);

  const all = readFileSync(capture, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Captured);
  const tasks = selectTasks(all, plan);

  // Worst case before spending anything: full input, full output budget, every model.
  let worst = 0;
  const unpriced = new Set<string>();
  for (const t of tasks) {
    const inTok = estimateTokens(t.instructions + t.input) + 1000 * t.images.length;
    for (const m of models) {
      try {
        worst += worstCaseCostUsd(m, inTok, t.maxOutputTokens, pricing);
      } catch (e) {
        if (e instanceof UnknownModelPriceError) unpriced.add(m);
        else throw e;
      }
    }
  }
  const counts = Object.fromEntries(Object.keys(plan).map((op) => [op, tasks.filter((t) => t.operation.startsWith(op)).length]));
  console.log(`Tasks: ${JSON.stringify(counts)} x ${models.length} models = ${tasks.length * models.length} calls`);
  console.log(`Worst-case cost: $${worst.toFixed(2)} (cap --max-usd ${maxUsd})`);
  if (unpriced.size) {
    console.log(`No price for: ${[...unpriced].join(', ')}. Add them with --pricing prices.json ({"<provider:model>": {"input":..,"cachedInput":..,"output":..}} per 1M tokens) so the cap can be enforced.`);
    return;
  }
  if (!opts.yes) {
    console.log('Dry run. Add --yes to make the calls.');
    return;
  }

  const provider = createLiveProvider({ AI_MODE: 'live', OPENAI_API_KEY: process.env.OPENAI_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, GEMINI_API_KEY: process.env.GEMINI_API_KEY });
  for (const m of models) {
    if (!provider.configured.includes(parseModelRef(m).provider)) throw new Error(`No API key for ${parseModelRef(m).provider} (model ${m})`);
  }
  mkdirSync(out, { recursive: true });

  const attempts: Attempt[] = [];
  let spent = 0;
  for (const [i, t] of tasks.entries()) {
    const labels = shuffle(models.map((_, k) => String.fromCharCode(65 + k)));
    for (const [k, m] of models.entries()) {
      const inTok = estimateTokens(t.instructions + t.input) + 1000 * t.images.length;
      if (spent + worstCaseCostUsd(m, inTok, t.maxOutputTokens, pricing) > maxUsd) {
        console.log(`Stopping: the next call could pass the $${maxUsd} cap (spent $${spent.toFixed(3)}).`);
        return finish(out, tasks, attempts, models);
      }
      const started = Date.now();
      try {
        const r = await provider.generateJson({ ...t, model: m });
        // The served model can be a dated snapshot or a refusal fallback; price it, else the requested model.
        let cost: number;
        try {
          cost = costUsd(r.model, r.usage, pricing);
        } catch {
          cost = costUsd(m, r.usage, pricing);
        }
        spent += cost;
        attempts.push({ task: i, model: m, label: labels[k]!, ok: true, output: r.data, latencyMs: Date.now() - started, costUsd: cost, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens });
      } catch (e) {
        attempts.push({ task: i, model: m, label: labels[k]!, ok: false, error: (e as Error).message.slice(0, 300), latencyMs: Date.now() - started, costUsd: null, inputTokens: 0, outputTokens: 0 });
      }
    }
    process.stdout.write(`\r${i + 1}/${tasks.length} tasks, $${spent.toFixed(3)} spent`);
  }
  console.log('');
  finish(out, tasks, attempts, models);
}

function finish(out: string, tasks: Captured[], attempts: Attempt[], models: string[]) {
  writeFileSync(path.join(out, 'results.json'), JSON.stringify({ models, attempts }, null, 2));
  const review = tasks
    .map((t, i) => {
      const answers = attempts
        .filter((a) => a.task === i)
        .sort((a, b) => a.label.localeCompare(b.label))
        .map(
          (a) => `<div class="ans"><h4>Answer ${a.label}</h4><pre>${esc(a.ok ? JSON.stringify(a.output, null, 2) : `FAILED: ${a.error}`)}</pre>
          <label>Score <select data-task="${i}" data-label="${a.label}"><option value="">-</option>${[1, 2, 3, 4, 5].map((n) => `<option>${n}</option>`).join('')}</select></label></div>`,
        )
        .join('');
      if (!answers) return '';
      return `<section><h3>Task ${i + 1} · ${esc(t.operation)}</h3><details><summary>What the model was given</summary><pre>${esc(t.input.slice(0, 6000))}</pre></details><div class="row">${answers}</div></section>`;
    })
    .join('');
  writeFileSync(
    path.join(out, 'review.html'),
    `<!doctype html><meta charset="utf-8"><title>Blind model review</title>
<style>body{font:14px system-ui;margin:24px;max-width:1400px}section{border-top:1px solid #ccc;padding:12px 0}.row{display:flex;gap:12px}.ans{flex:1;min-width:0}pre{white-space:pre-wrap;background:#f6f6f6;padding:8px;font-size:12px;max-height:420px;overflow:auto}</style>
<h1>Blind model review</h1><p>Score each answer 1 (unusable) to 5 (would send as-is). Labels are shuffled per task. When done: <button id="dl">Download scores</button> and save scores.json next to results.json.</p>
${review}
<script>document.getElementById('dl').onclick=()=>{const s=[...document.querySelectorAll('select')].filter(e=>e.value).map(e=>({task:+e.dataset.task,label:e.dataset.label,score:+e.value}));const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(s)],{type:'application/json'}));a.download='scores.json';a.click();};</script>`,
  );
  console.log(`Wrote ${path.join(out, 'review.html')} and results.json. Score the answers, save scores.json there, then run: report --out ${out}`);
}

function report(opts: Record<string, string | true>) {
  const out = String(opts.out ?? '');
  const { models, attempts } = JSON.parse(readFileSync(path.join(out, 'results.json'), 'utf8')) as { models: string[]; attempts: Attempt[] };
  const scoresFile = path.join(out, 'scores.json');
  const scores = existsSync(scoresFile) ? (JSON.parse(readFileSync(scoresFile, 'utf8')) as { task: number; label: string; score: number }[]) : [];
  const rows = models.map((m) => {
    const mine = attempts.filter((a) => a.model === m);
    const ok = mine.filter((a) => a.ok);
    const s = scores.filter((x) => mine.some((a) => a.task === x.task && a.label === x.label)).map((x) => x.score);
    const cost = ok.reduce((t, a) => t + (a.costUsd ?? 0), 0);
    const lat = ok.map((a) => a.latencyMs).sort((a, b) => a - b);
    return {
      model: m,
      calls: mine.length,
      failed: mine.length - ok.length,
      'avg score': s.length ? +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2) : '-',
      scored: s.length,
      '$ per task': ok.length ? +(cost / ok.length).toFixed(5) : '-',
      '$ per 1000 tasks': ok.length ? +((cost / ok.length) * 1000).toFixed(2) : '-',
      'p50 latency s': lat.length ? +(lat[Math.floor(lat.length / 2)]! / 1000).toFixed(1) : '-',
    };
  });
  console.table(rows);
  if (!scores.length) console.log('No scores.json yet: quality columns are empty.');
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

const { cmd, opts } = args();
const main = cmd === 'run' ? run(opts) : cmd === 'report' ? Promise.resolve(report(opts)) : Promise.reject(new Error('Usage: compare-models.ts run|report [options]; see the comment at the top of this file'));
main.catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
