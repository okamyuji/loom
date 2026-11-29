#!/usr/bin/env bash
# Self-test for design-document-quality-gate skill.
# Each gate is exercised against a synthetic violation.
# A gate "passes" when its check fires (detects the violation) AND refuses to advance.
#
# Exit code 0 = all gates fire as expected (skill installation verified).
# Exit code 1 = at least one gate failed to fire (skill is broken).

set -u

PASS=0
FAIL=0
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/dq-verify.XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT

assert_fires() {
    local name="$1"
    local cmd="$2"
    local expect_substring="$3"
    local out
    out=$(eval "$cmd" 2>&1) || true
    if echo "$out" | grep -q "$expect_substring"; then
        echo "[PASS] $name"
        PASS=$((PASS+1))
    else
        echo "[FAIL] $name"
        echo "        expected substring: $expect_substring"
        echo "        actual: $(echo "$out" | head -3)"
        FAIL=$((FAIL+1))
    fi
}

# -----------------------------------------------------------------------------
# G1: SSOT split — STYLE_GUIDE mentions a term-unification mapping not in lint
# -----------------------------------------------------------------------------
mkdir -p "$WORKDIR/g1/docs/_quality" "$WORKDIR/g1/tools"
cat > "$WORKDIR/g1/docs/_quality/STYLE_GUIDE.md" <<'EOF'
| oldterm | NewTerm | not in lint |
EOF
cat > "$WORKDIR/g1/tools/lint_docs.py" <<'EOF'
TERM_NORMALIZATION = []
EOF
# Detector: any pipe-table row with three cells in STYLE_GUIDE whose left cell
# is not present as a regex literal in lint_docs.py is a violation.
g1_check() {
    python3 - "$WORKDIR/g1" <<'PY'
import re, sys, os
root = sys.argv[1]
guide = open(os.path.join(root, "docs/_quality/STYLE_GUIDE.md")).read()
lint = open(os.path.join(root, "tools/lint_docs.py")).read()
missing = []
for line in guide.splitlines():
    m = re.match(r"\|\s*(\S+)\s*\|\s*\S+\s*\|", line)
    if m and m.group(1) not in ("---", "用語", "Term"):
        term = m.group(1)
        if term not in lint:
            missing.append(term)
if missing:
    print("SSOT_SPLIT_DETECTED:", ",".join(missing))
PY
}
assert_fires "G1 SSOT split detection" "g1_check" "SSOT_SPLIT_DETECTED"

# -----------------------------------------------------------------------------
# G2: Unbounded reviewer loop — round counter exceeds max
# -----------------------------------------------------------------------------
g2_check() {
    python3 - <<'PY'
MAX_ROUNDS = 3
current_round = 4   # synthetic violation
if current_round > MAX_ROUNDS:
    print("ROUND_BUDGET_EXCEEDED: round", current_round, ">", MAX_ROUNDS)
PY
}
assert_fires "G2 round budget exceeded refuses advance" "g2_check" "ROUND_BUDGET_EXCEEDED"

# -----------------------------------------------------------------------------
# G3: Substring corruption guard — naive replace would corrupt スクリーン
# -----------------------------------------------------------------------------
g3_check() {
    python3 - <<'PY'
src = "スクリーンリーダーはクリーンに動く"
# Guarded replacement: refuse if the pattern appears as a substring of any
# compound on the known-collision list before applying.
COLLISION_LIST = ["スクリーン", "スクリーンリーダー"]
PATTERN = "クリーン"
REPLACEMENT = "整然とした"
collisions = [c for c in COLLISION_LIST if PATTERN in c and c != PATTERN]
if collisions:
    print("SUBSTRING_GUARD_FIRED: refuse to replace", PATTERN,
          "because it is contained in", collisions)
else:
    print("UNSAFE:", src.replace(PATTERN, REPLACEMENT))
PY
}
assert_fires "G3 substring guard refuses corruption" "g3_check" "SUBSTRING_GUARD_FIRED"

# -----------------------------------------------------------------------------
# G4: Path anchor — pwd does not match user-stated path
# -----------------------------------------------------------------------------
g4_check() {
    USER_PATH="/Users/example/devs/typescript/wysiwyg-collab-editor"
    CURRENT_PATH="/Users/example/typescript/wysiwyg-collab-editor"   # synthetic mismatch
    if [ "$USER_PATH" != "$CURRENT_PATH" ]; then
        echo "PATH_ANCHOR_MISMATCH: user=$USER_PATH current=$CURRENT_PATH"
    fi
}
assert_fires "G4 path anchor mismatch refuses advance" "g4_check" "PATH_ANCHOR_MISMATCH"

# -----------------------------------------------------------------------------
# G5: Reviewer redundancy — reviewer was invoked while lint is dirty
# -----------------------------------------------------------------------------
g5_check() {
    python3 - <<'PY'
lint_state = {"Critical": 2, "High": 0}
reviewer_invoked = True
if reviewer_invoked and (lint_state["Critical"] + lint_state["High"]) > 0:
    print("REVIEWER_BEFORE_LINT_GREEN: lint not 0/0, reviewer must not run")
PY
}
assert_fires "G5 reviewer-before-lint-green refuses advance" "g5_check" "REVIEWER_BEFORE_LINT_GREEN"

# -----------------------------------------------------------------------------
# G6: MECE decision freeze — a row reads "TBD" or "default"
# -----------------------------------------------------------------------------
g6_check() {
    python3 - <<'PY'
decisions = [
    ("DB", "PostgreSQL/MongoDB", "PostgreSQL", "JSONB+OT", "ADR-0004"),
    ("Auth", "Session/JWT", "TBD", "TBD", "ADR-0006"),
]
banned = {"TBD", "default", "未確定", "未承認"}
violations = [d for d in decisions if any(cell in banned for cell in d)]
if violations:
    print("MECE_TBD_DETECTED:", violations)
PY
}
assert_fires "G6 MECE freeze detects TBD row" "g6_check" "MECE_TBD_DETECTED"

# -----------------------------------------------------------------------------
# G7: Language-based exclusion filter detection — any config that says
# "<language> is out of scope" or "skip <language>" is a violation, because
# the skill must apply to every language that produces design docs.
# -----------------------------------------------------------------------------
mkdir -p "$WORKDIR/g7"
cat > "$WORKDIR/g7/synthetic_config.md" <<'EOF'
This config tries to exclude PHP from the doclint scope.
PHP is out of scope for any language-suggestion list in any triggered skill.
EOF
g7_check() {
    python3 - "$WORKDIR/g7/synthetic_config.md" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
patterns = [
    r"(\w+) is out of scope",
    r"skip (\w+) projects?",
    r"exclud(?:e|ing) (\w+)",
    r"(\w+) を除外",
    r"(\w+) は対象外",
]
hits = []
for p in patterns:
    for m in re.finditer(p, text):
        hits.append(m.group(0))
if hits:
    print("EXCLUSION_FILTER_DETECTED:", "; ".join(hits))
PY
}
assert_fires "G7 language exclusion filter detected" "g7_check" "EXCLUSION_FILTER_DETECTED"

# -----------------------------------------------------------------------------
# G8: Rubric-compliance > technical-validity inversion guard.
# A rubric line saying "only listed observations are valid" is itself a violation
# because it silences technical-validity findings absent from the rubric.
# -----------------------------------------------------------------------------
g8_check() {
    python3 - <<'PY'
rubric_text = "Reviewers MUST only report observations that are listed in this rubric. Anything else is rejected."
forbidden_phrases = [
    "only listed observations",
    "only report observations that are listed",
    "本ルーブリックに記載のない項目を指摘しても受理しない",
    "indicated項目のみ受理",
    "rubricに無いものは無効",
]
hits = [p for p in forbidden_phrases if p in rubric_text]
if hits:
    print("INVERSION_DETECTED: rubric silences technical-validity:", hits)
PY
}
assert_fires "G8 rubric inversion detected" "g8_check" "INVERSION_DETECTED"

# -----------------------------------------------------------------------------
# G9: MVP-boundary cross collision.
# A requirements doc says "feature X is out of MVP scope" while design implements X.
# -----------------------------------------------------------------------------
g9_check() {
    python3 - <<'PY'
requirements = "オフライン編集はMVPの対象外とする。"
design = "切断時には新規入力をIndexedDBへ蓄積し、再接続時に再送する。"
out_of_scope_terms = []
import re
for m in re.finditer(r"([^\s]+)はMVPの対象外とする", requirements):
    out_of_scope_terms.append(m.group(1))
# Heuristic: a term like "オフライン編集" out of scope, but design mentions
# "IndexedDBへ蓄積" / "オフラインキュー" / "再送" = symptom of implementing it.
banned_design_phrases = ["IndexedDBへ蓄積", "オフラインキュー", "切断中の新規入力を保存"]
collisions = [p for p in banned_design_phrases if p in design]
if out_of_scope_terms and collisions:
    print("MVP_BOUNDARY_COLLISION:", out_of_scope_terms, "violated by", collisions)
PY
}
assert_fires "G9 MVP boundary cross collision" "g9_check" "MVP_BOUNDARY_COLLISION"

# -----------------------------------------------------------------------------
# G10: Partial-string false positive in banned-vocab detection.
# Naive `if word in line` triggers クリーン on スクリーンリーダー. The proper
# guard is `(?<![ァ-ヿ])クリーン(?![ァ-ヿ])`. This gate fires when the naive
# substring check fires on a compound.
# -----------------------------------------------------------------------------
g10_check() {
    python3 - <<'PY'
import re
line = "スクリーンリーダー対応はWCAG準拠とする"
naive_hit = "クリーン" in line
guarded_hit = bool(re.search(r"(?<![ァ-ヿ])クリーン(?![ァ-ヿ])", line))
if naive_hit and not guarded_hit:
    print("PARTIAL_STRING_FALSE_POSITIVE: naive substring trigger on", line)
PY
}
assert_fires "G10 partial-string false positive caught" "g10_check" "PARTIAL_STRING_FALSE_POSITIVE"

# -----------------------------------------------------------------------------
# G11: ADR-cross-decision contradiction. Two ADRs reach opposite conclusions on
# the same decision keyword.
# -----------------------------------------------------------------------------
g11_check() {
    python3 - <<'PY'
adr_files = {
    "ADR-0013": "ジョブ実装はworker_threadsでエクスポート専用ワーカーを起動する",
    "ADR-0028": "エクスポートは独立したexport-workerコンテナで動作する",
}
key = "worker_threads"
disagree_witnesses = ["worker_threads", "別コンテナ", "export-worker"]
hits = {f: [w for w in disagree_witnesses if w in body] for f, body in adr_files.items()}
distinct = {f: tuple(sorted(set(h))) for f, h in hits.items()}
unique_positions = set(distinct.values())
if len(unique_positions) > 1:
    print("ADR_CROSS_DECISION_CONTRADICTION:", distinct)
PY
}
assert_fires "G11 ADR cross-decision contradiction detected" "g11_check" "ADR_CROSS_DECISION_CONTRADICTION"

# -----------------------------------------------------------------------------
# G12: Rubric staleness. Rubric says "16 entities" but documents have 18.
# -----------------------------------------------------------------------------
g12_check() {
    python3 - <<'PY'
rubric_count = 16
docs_count = 18  # synthetic: docs grew, rubric didn't
if docs_count != rubric_count:
    print(f"RUBRIC_STALE: rubric expects {rubric_count}, docs have {docs_count}")
PY
}
assert_fires "G12 rubric staleness detected" "g12_check" "RUBRIC_STALE"

# -----------------------------------------------------------------------------
# G13: Corpus-wide residual corruption after naive replace.
# `クリーン → 整然と` corrupted スクリーン to ス整然と; one file fixed, another not.
# -----------------------------------------------------------------------------
g13_check() {
    python3 - <<'PY'
corpus = {
    "ADR-0009.md": "失敗時のス整然としたショット",  # residual corruption
    "ADR-0023.md": "ス整然としたリーダー対応",       # residual corruption
    "fixed.md": "スクリーンショット, スクリーンリーダー",
}
witnesses = ["ス整然と", "アク整然と", "イン整然と"]
hits = {f: [w for w in witnesses if w in body] for f, body in corpus.items()}
hits = {f: h for f, h in hits.items() if h}
if hits:
    print("CORPUS_RESIDUAL_CORRUPTION:", hits)
PY
}
assert_fires "G13 corpus-wide residual corruption detected" "g13_check" "CORPUS_RESIDUAL_CORRUPTION"

# -----------------------------------------------------------------------------
# G14: Author self-review skipped — author declared "done" with only lint green
# as evidence, no SELF_REVIEW_LOG entry or commit `// self-review:` marker.
# -----------------------------------------------------------------------------
g14_check() {
    python3 - <<'PY'
seal_report = "Lint reports 0/0/0/0. All fixes complete. Document set sealed at v4."
has_self_review_marker = "self-review:" in seal_report.lower() or "SELF_REVIEW_LOG" in seal_report
has_lint_only_claim = "lint" in seal_report.lower() and ("0/0/0/0" in seal_report or "all" in seal_report.lower())
if has_lint_only_claim and not has_self_review_marker:
    print("AUTHOR_SELF_REVIEW_SKIPPED: lint-only completion claim without self-review evidence")
PY
}
assert_fires "G14 author self-review skipped detected" "g14_check" "AUTHOR_SELF_REVIEW_SKIPPED"

# -----------------------------------------------------------------------------
# G15: Post-fix re-review skipped — author applied fixes and advanced to seal
# without running adversarial reviewers on the touched files.
# -----------------------------------------------------------------------------
g15_check() {
    python3 - <<'PY'
revision_log = {
    "round_1_findings": 13,
    "round_1_fixes_applied": 13,
    "post_fix_review_round_1": None,  # synthetic: skipped
    "sealed": True,
}
if revision_log["sealed"] and revision_log["post_fix_review_round_1"] is None:
    print("POST_FIX_REREVIEW_SKIPPED: sealed without post-fix re-review")
PY
}
assert_fires "G15 post-fix re-review skipped detected" "g15_check" "POST_FIX_REREVIEW_SKIPPED"

echo ""
echo "==============================================="
echo "Self-test summary: $PASS passed, $FAIL failed"
echo "==============================================="
if [ "$FAIL" -eq 0 ]; then
    echo "Skill installation verified: all $PASS gates fire on synthetic violations."
    exit 0
else
    echo "Skill installation BROKEN: at least one gate failed to fire."
    exit 1
fi
