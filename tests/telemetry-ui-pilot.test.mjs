import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewDetail} from '../src/ui.mjs';

test('owner review detail shows bounded model usage and coverage without claiming a price',async()=>{
  const row={id:1,pr_number:1011,pr_title:'Pilot fixture',author:'dev',
    head_sha:'a'.repeat(40),full_name:'ibboabdoli-ai/Proffera',
    status:'completed',summary:'Shadow review completed',findings_json:'[]',
    total_batches:1,completed_batches:1,
    results_json:JSON.stringify([{summary:'reviewed',findings:[],
      coverage:{complete:true,reviewed:2,reviewable:2},
      telemetry:{model:'gpt-6-luna',durationMs:95,
        tokens:{inputTokens:31,outputTokens:5,totalTokens:36}}}])};
  const db={prepare:()=>({get:async()=>row})};
  const html=await reviewDetail(db,{id:7,login:'owner'},'csrf',1);
  assert.match(html,/Model calls: 1/);
  assert.match(html,/reported tokens: 36/);
  assert.match(html,/Preflight file coverage: 2\/2/);
  assert.match(html,/Cost requires provider billing data/);
});
