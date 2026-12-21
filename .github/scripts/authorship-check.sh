#!/usr/bin/env bash
# Every commit in a range lists only the repo owner as its human author.
#
# Usage: authorship-check.sh <base-sha> <head-sha> [pr-state]   (checks base..head)
# pr-state (or env PR_STATE) is the PR's state: `open` or `closed`. Only a
# non-open state may skip an unreachable range; unset counts as open.
# OWNER_ONLY=0 (env) drops the owner allowlist for a public repo that welcomes
# outside contributors: authors and committers may be anyone, but AI identities,
# AI trailers and generated-with footers still fail.
#
# A local hook binds only the sessions that run it. A delegated agent can commit
# under a human-looking identity and skip hooks, and only its own report then
# surfaces it. A guard that rejects AI identities only does not catch that, so
# a repo that one person owns also allowlists the owner:
#   - every author is the owner;
#   - every committer is the owner or GitHub (a merge made on github.com).
#
# The message checks read the whole message and match at the start of a line, so
# a marker in any paragraph fails. What fails: a line that starts with an AI
# Co-Authored-By, Assisted-by or Generated-by trailer, `Claude-Session:`, a
# `https://claude.ai/code/session_` link (bare or after a `Word:` label), a
# Generated with/by footer naming an AI (plain, bold, italic or linked), or a
# line that starts with the robot emoji, or holds one after a space anywhere. That holds inside a fenced or indented
# quote too. What passes: a message that mentions the markers mid-sentence or
# inside backticks, a human Co-Authored-By, and any other claude.ai link.
# The workflow runs this script; run it locally with the same two shas.
#
# Text mode: `authorship-check.sh --text [label] < file` reads the marker patterns over standard
# input (the workflow's pull-request-body step), exit 1 when it carries one.
#
# The marker patterns are the generated block below. Copy this file whole from the
# template and never edit the block in a copy: an audit compares its hash.
set -euo pipefail

# BEGIN GENERATED patterns (version 2); copied from the template, never edited in a copy
AI='Claude|Anthropic|Copilot|GPT|OpenAI|Gemini'
MARKER_IDS=(co-author co-author-vendor-mail assisted-by session-trailer session-url generated-footer robot robot-midline author-byline)
MARKER_MSGS=(
  'has an AI Co-Authored-By line'
  'has an AI Co-Authored-By line'
  'has an AI Assisted-by or Generated-by trailer'
  'references a Claude session'
  'references a Claude session'
  'has a generated-with footer'
  'has a generated-with footer'
  'has a robot emoji after a space'
  'has an AI Author byline'
)
MARKER_ERES=(
  '^[[:blank:]]*(Co-Authored-By:([^<]*[^A-Za-z<])?(Claude|Anthropic|Copilot|GPT|OpenAI|Gemini|Sonnet|Opus|Haiku|Codex|Llama|Mistral|Grok|DeepSeek|Qwen|Cursor Agent|OpenCode|AI)([^A-Za-z]|$))'
  '^[[:blank:]]*(Co-Authored-By:[^<]*<[^<>@]*@(anthropic|openai)\.(com|ai)>)'
  '^[[:blank:]]*((Assisted|Generated)-by:([^<]*[^A-Za-z<])?(Claude|Anthropic|Copilot|GPT|OpenAI|Gemini|Sonnet|Opus|Haiku|Codex|Llama|Mistral|Grok|DeepSeek|Qwen|Cursor Agent|OpenCode|AI)([^A-Za-z]|$))'
  '^[[:blank:]]*([*_[(<]*Claude-Session:)'
  '^[[:blank:]]*([*_[(<]*([A-Za-z-]+:[[:blank:]]*[*_[(<]*)?https://claude\.ai/code/session_)'
  '^[[:blank:]]*([*_[(<]*Generated (with|by).*[^A-Za-z](Claude|Anthropic|Copilot|GPT|OpenAI|Gemini|AI)([^A-Za-z]|$))'
  '^[[:blank:]]*([*_[(<]*🤖)'
  '[[:space:]]🤖'
  '^[[:blank:]]*(Author:([^<]*[^A-Za-z<])?(Claude|Anthropic|Copilot|GPT|OpenAI|Gemini|Sonnet|Opus|Haiku|Codex|Llama|Mistral|Grok|DeepSeek|Qwen|Cursor Agent|OpenCode|AI)([^A-Za-z]|$))'
)
# END GENERATED

# Prints one ::error::-line per marker the text carries. Returns 1 for a marker, 2 when grep itself
# failed (a bad pattern, an unreadable input): an error must fail the check, never pass it.
# LC_ALL=C: bytes, not characters, so an invalid UTF-8 byte cannot hide a marker (`.` does not match
# an encoding error in a UTF-8 locale); the robot emoji still matches as its four bytes.
# A line ends at a newline only. Here-strings, not `printf | grep -q`: under pipefail grep -q exits on
# its first match, printf dies of SIGPIPE on a text over 64 KiB, and the pipeline reads as no match.
check_text() {
  local label="$1" text="$2" i rc hit=0
  for i in "${!MARKER_IDS[@]}"; do
    rc=0
    LC_ALL=C grep -qiE "${MARKER_ERES[$i]}" <<<"$text" || rc=$?
    case "$rc" in
      0)
        echo "::error::$label ${MARKER_MSGS[$i]}"
        [ "$hit" -eq 2 ] || hit=1
        ;;
      1) ;;
      *)
        echo "::error::$label authorship check could not run (grep exit $rc on ${MARKER_IDS[$i]})"
        hit=2
        ;;
    esac
  done
  return "$hit"
}

if [ "${1:-}" = --text ]; then
  rc=0
  check_text "${2:-the text}" "$(cat)" || rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "✓ ${2:-the text} carries no AI attribution"
  fi
  exit "$rc"
fi

BASE="${1:?usage: authorship-check.sh <base-sha> <head-sha>}"
HEAD="${2:?usage: authorship-check.sh <base-sha> <head-sha>}"
PR_STATE="${3:-${PR_STATE:-open}}"
OWNER='gudrodur@gmail.com'
OWNER_ONLY="${OWNER_ONLY:-1}"

# A merged PR whose head branch was deleted leaves its head sha unreachable, so
# re-running this on an edited, already-merged PR cannot walk the range. The
# commits were checked when the PR was open: skip with a notice, but ONLY when
# the PR is not open. On an open PR an unreachable range means a shallow
# checkout, and skipping would turn every open PR green.
if ! git cat-file -e "$BASE^{commit}" 2>/dev/null || ! git cat-file -e "$HEAD^{commit}" 2>/dev/null; then
  if [ "$PR_STATE" != open ]; then
    echo "::notice::commit range $BASE..$HEAD is not reachable (PR is $PR_STATE, head branch deleted); commit checks skipped"
    exit 0
  fi
  echo "::error::commit range $BASE..$HEAD is not reachable on an open PR; the checkout is too shallow. Set fetch-depth: 0 on actions/checkout."
  exit 1
fi
failed=0

while IFS='|' read -r sha an ae cn ce; do
  [ -n "$sha" ] || continue
  if [ "$OWNER_ONLY" = 1 ]; then
    if [ "$ae" != "$OWNER" ]; then
      echo "::error::$sha is authored by $an <$ae>, not the owner"
      failed=1
    fi
    case "$ce" in
      "$OWNER" | noreply@github.com) ;;
      *)
        echo "::error::$sha is committed by $cn <$ce>, neither the owner nor GitHub"
        failed=1
        ;;
    esac
  fi
  for field in "$an <$ae>" "$cn <$ce>"; do
    if grep -qiE "$AI|noreply@anthropic\.com" <<<"$field"; then
      echo "::error::$sha is attributed to an AI identity: $field"
      failed=1
    fi
  done
done < <(git log --format='%H|%an|%ae|%cn|%ce' "$BASE..$HEAD")

while read -r sha; do
  [ -n "$sha" ] || continue
  # The whole message body, not only the trailer block: git reads trailers from the
  # last paragraph only, so a marker in an earlier paragraph would pass.
  msg=$(git log -1 --format=%B "$sha")
  rc=0
  check_text "$sha" "$msg" || rc=$?
  if [ "$rc" -ne 0 ]; then
    failed=1
  fi
done < <(git log --format='%H' "$BASE..$HEAD")

if [ "$failed" -ne 0 ]; then
  echo "Commits list only the owner as author. Rewrite the offending commits" \
       "(git commit --amend --reset-author, or a rebase) and force-push the branch."
  exit 1
fi
echo "✓ every commit in the range carries no AI attribution"
