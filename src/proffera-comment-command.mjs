import {isProffera} from './review-policy.mjs';

/** Interpret a command only after the caller has verified GitHub's webhook HMAC.
 * The SHA is mandatory so delayed delivery cannot review a newer PR version.
 */
export function profferaOwnerShadowCommandSha(payload){
  if(payload?.action!=='created' || !isProffera(payload.repository?.full_name) ||
     !payload.issue?.pull_request ||
     payload.sender?.login!=='ibboabdoli-ai' ||
     payload.comment?.user?.login!=='ibboabdoli-ai' ||
     !Number.isSafeInteger(payload.sender?.id) ||
     payload.sender.id!==payload.comment.user.id)return null;
  const match=String(payload.comment.body||'').trim()
    .match(/^@reviewforge-ibbo-dev\s+shadow\s+([0-9a-f]{40})$/i);
  return match?match[1].toLowerCase():null;
}
