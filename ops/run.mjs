import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export function summary(result) {
  const {usage, total_cost_usd, duration_ms, num_turns} = result;
  const metrics = {total_cost_usd, duration_ms, num_turns};
  for (const key of ['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens'])
    metrics[key] = usage?.[key] ?? null;
  for (const [key,value] of Object.entries(metrics)) {
    if (value === null && key.startsWith('cache_')) continue;
    if (!Number.isFinite(value) || value < 0) throw Error('Invalid usage');
  }
  return {run:randomUUID(), ok:result.type==='result' && result.subtype==='success' &&
    result.is_error===false, ...metrics};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [budget,task] = process.argv.slice(2);
  if (!task?.trim() || !Number.isFinite(+budget) || +budget<=0 || +budget>10)
    throw Error('Usage: node ops/run.mjs <USD up to 10> "<task>"');
  const child = spawnSync('claude',['-p','--output-format','json','--max-budget-usd',
    String(+budget),'--max-turns','16'],{input:task,encoding:'utf8',timeout:600000,killSignal:"SIGKILL",
    maxBuffer:8*1024*1024,cwd:fileURLToPath(new URL('../',import.meta.url))});
  if (child.error) throw child.error;
  let result;
  try {result=JSON.parse(child.stdout)} catch {throw Error('Missing Claude JSON. Cost unknown')}
  const row=summary(result);
  row.ok &&= child.status===0;
  console.log(JSON.stringify(row));
  if (!row.ok) process.exitCode=1;
}
