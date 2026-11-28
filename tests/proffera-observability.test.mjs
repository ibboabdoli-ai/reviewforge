import test from 'node:test';
import assert from 'node:assert/strict';
import {planReviewBatches} from '../src/reviewer.mjs';
import {providerUsage,reviewFailureMessage} from '../src/review-telemetry.mjs';
import {config} from '../src/config.mjs';
import {analyzePullRequestStep} from '../src/incremental-review.mjs';

const sha='b'.repeat(40);
const target={reviewId:82,repository:'ibboabdoli-ai/Proffera',number:1011,
  headSha:sha,installationId:3,postMode:'dry-run',allowDraft:true};
const file={filename:'src/auth.ts',status:'modified',patch:'@@ -1 +1,2 @@\n guard();\n+newRule();'};

test('deleted guards and workflow files make coverage incomplete before paid use',()=>{
  const changed=[file,{filename:'src/permissions.ts',status:'removed'},
    {filename:'.github/workflows/protect.yml',status:'removed'},
    {filename:'src/check.ts',status:'modified',patch:'@@ -1,2 +1 @@\n-guard();\n stay();'}];
  const {coverage}=planReviewBatches(changed,{maxBatchCharacters:24000});
  assert.equal(coverage.complete,false);
  assert.equal(coverage.removedCode,1);
  assert.equal(coverage.removedWorkflows,1);
  assert.equal(coverage.unanchoredDeletions,1);
});

test('changed SHA after quota reservation stops before model call',async()=>{
  const old={enabled:config.aiProfferaPilotEnabled,limit:config.aiPilotMaxModelCalls};
  config.aiProfferaPilotEnabled=true;config.aiPilotMaxModelCalls=10;
  let apiCalls=0,modelCalls=0;
  try{
    const result=await analyzePullRequestStep(target,{
      githubApi:async()=>({state:'open',draft:true,head:{sha:++apiCalls===1?sha:'c'.repeat(40)}}),
      installationToken:async()=> 'test-token',changedFiles:async()=>[file],
      loadProgress:async()=>null,reserveModelCalls:async()=>({allowed:true}),
      initProgress:async()=>true,saveProgress:async()=>true,
      reviewWithAI:async()=>{modelCalls++;return {summary:'unexpected',findings:[]};}
    });
    assert.equal(result.status,'superseded');
    assert.equal(modelCalls,0);
  }finally{config.aiProfferaPilotEnabled=old.enabled;config.aiPilotMaxModelCalls=old.limit;}
});

test('usage counters are validated and failed calls keep bounded telemetry',()=>{
  assert.deepEqual(providerUsage({input_tokens:12,output_tokens:3,total_tokens:15}),
    {inputTokens:12,outputTokens:3,totalTokens:15});
  assert.equal(providerUsage({input_tokens:12,output_tokens:3,total_tokens:14}),null);
  const error=new Error('provider incomplete');
  error.telemetry={model:'gpt-6-luna',durationMs:70,
    tokens:{inputTokens:12,outputTokens:3,totalTokens:15}};
  assert.match(reviewFailureMessage(error),/inputTokens=12; outputTokens=3; totalTokens=15/);
});
