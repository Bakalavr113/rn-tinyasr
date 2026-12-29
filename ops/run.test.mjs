import test from 'node:test';
import assert from 'node:assert/strict';
import {summary} from './run.mjs';
const sample={type:'result',subtype:'success',is_error:false,total_cost_usd:0.2,
 duration_ms:40,num_turns:2,result:'secret',usage:{input_tokens:3,output_tokens:8,cache_read_input_tokens:17}};
test('allowlists counters, preserves unknowns',()=>{
 const row=summary(sample);
 assert.equal(row.ok,true);
 assert.equal(row.cache_read_input_tokens,17);
 assert.equal(row.cache_creation_input_tokens,null);
 assert.ok(!JSON.stringify(row).includes('secret'));
});
test('records failure and rejects unknown cost',()=>{
 assert.equal(summary({...sample,subtype:'error_max_turns'}).ok,false);
 assert.throws(()=>summary({...sample,total_cost_usd:null}));
});
