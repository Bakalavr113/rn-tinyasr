import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {summary} from './run.mjs';
const main={inputTokens:3,outputTokens:8,cacheReadInputTokens:17,cacheCreationInputTokens:5};
const sub={inputTokens:100,outputTokens:20,cacheReadInputTokens:30,cacheCreationInputTokens:40};
const sample={type:'result',subtype:'success',is_error:false,total_cost_usd:0.2,
 duration_ms:40,num_turns:2,result:'secret',usage:{input_tokens:3,output_tokens:8},
 modelUsage:{main},permission_denials:[],subagent_stats:{spawned:0}};
test('allowlists counters, preserves unknowns',()=>{
 const {cacheCreationInputTokens,...partial}=main;
 const row=summary({...sample,modelUsage:{main:partial},permission_denials:undefined,subagent_stats:undefined});
 assert.equal(row.ok,true);
 assert.equal(row.cache_read_input_tokens,17);
 assert.equal(row.cache_creation_input_tokens,null);
 assert.equal(row.permission_denials,null);
 assert.equal(row.subagents,null);
 assert.ok(!JSON.stringify(row).includes('secret'));
});
test('counts subagent tokens on every model',()=>{
 const row=summary({...sample,modelUsage:{main,sub},subagent_stats:{spawned:1}});
 assert.equal(row.input_tokens,103);
 assert.equal(row.output_tokens,28);
 assert.equal(row.cache_read_input_tokens,47);
 assert.equal(row.cache_creation_input_tokens,45);
 assert.equal(row.subagents,1);
});
test('counts denied tools without leaking their input',()=>{
 const row=summary({...sample,permission_denials:[{tool_name:'Edit',tool_input:{file_path:'secret'}}]});
 assert.equal(row.permission_denials,1);
 assert.ok(!JSON.stringify(row).includes('secret'));
});
test('records failure and rejects unknown cost',()=>{
 assert.equal(summary({...sample,subtype:'error_max_turns'}).ok,false);
 assert.throws(()=>summary({...sample,total_cost_usd:null}));
 assert.throws(()=>summary({...sample,modelUsage:undefined}));
 assert.throws(()=>summary({...sample,modelUsage:{}}));
});
test('runs through a symlinked path instead of exiting silently',()=>{
 const dir=mkdtempSync(join(tmpdir(),'tinyasr-run-'));
 try {
  symlinkSync(fileURLToPath(new URL('.',import.meta.url)),join(dir,'ops'));
  // no arguments: the usage error proves that the script body ran, before any call to claude
  const child=spawnSync(process.execPath,[join(dir,'ops/run.mjs')],{encoding:'utf8'});
  assert.notEqual(child.status,0);
  assert.match(child.stderr,/Usage:/);
 } finally {rmSync(dir,{recursive:true,force:true})}
});
