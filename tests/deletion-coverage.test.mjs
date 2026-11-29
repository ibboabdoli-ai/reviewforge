import test from 'node:test';
import assert from 'node:assert/strict';
import {planReviewBatches,addedLines,removedLines,validateFindings} from '../src/reviewer.mjs';
import {postReview} from '../src/github.mjs';

const patch='@@ -10,3 +10,2 @@\n keep();\n-guard();\n stay();';
const file={filename:'src/permission.ts',status:'modified',patch};
const finding={path:file.filename,line:11,side:'LEFT',severity:'high',category:'security',
  title:'Guard removed',body:'A caller can now bypass the permission guard.',confidence:0.9};

test('a deletion-only hunk is included in full review coverage',()=>{
  const {batches,coverage}=planReviewBatches([file],{maxBatchCharacters:24000});
  assert.equal(coverage.complete,true);
  assert.equal(coverage.reviewed,1);
  assert.equal(coverage.unanchoredDeletions,0);
  assert.equal(batches.flat()[0].patch,patch);
  assert.deepEqual([...removedLines(patch)],[11]);
});

test('deleted-line findings require the correct old line and LEFT side',()=>{
  assert.deepEqual(validateFindings([finding],[file]),[finding]);
  assert.deepEqual(validateFindings([{...finding,side:'RIGHT'}],[file]),[]);
  assert.deepEqual(validateFindings([{...finding,line:10}],[file]),[]);
  assert.deepEqual(validateFindings([{...finding,side:'CONTEXT'}],[file]),[]);
});

test('GitHub inline review uses LEFT for a deleted guard',async()=>{
  const oldFetch=globalThis.fetch;
  let sent;
  globalThis.fetch=async(_url,request)=>{
    sent=JSON.parse(request.body);
    return {ok:true,text:async()=> '{}'};
  };
  try{
    assert.equal(await postReview({repoFullName:'ibboabdoli-ai/Proffera',prNumber:954,
      headSha:'a'.repeat(40),token:'fixture',summary:'One issue',findings:[finding]}),'inline');
    assert.equal(sent.comments[0].side,'LEFT');
    assert.equal(sent.comments[0].line,11);
    assert.equal(sent.event,'COMMENT');
  }finally{globalThis.fetch=oldFetch;}
});

test('header-looking source text inside a hunk counts as a changed line',()=>{
  assert.deepEqual([...removedLines('@@ -10,3 +10 @@\n---remaining;\n-guard();\n stay();')],[10,11]);
  assert.deepEqual([...addedLines('@@ -10 +10,3 @@\n+++remaining;\n+guard();\n stay();')],[10,11]);
});

test('actual file headers before a hunk are not anchors',()=>{
  const patch='--- a/test\n+++ b/test\n@@ -4 +4 @@\n-old();\n+new();';
  assert.deepEqual([...removedLines(patch)],[4]);
  assert.deepEqual([...addedLines(patch)],[4]);
});
