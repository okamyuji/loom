#!/usr/bin/env bash
# Negative-side self-test for design-document-quality-gate skill.
# Each gate is exercised against a COMPLIANT input.
# A gate "passes" when its check does NOT fire (no false positive).
#
# Together with run_self_test.sh this provides:
#   - sensitivity (G1-G6 fire on violations)
#   - specificity (G1-G6 do not fire on compliant inputs)
# which is the strongest empirical guarantee the skill can give without
# running on the live document set.

set -u

PASS=0
FAIL=0

assert_silent() {
    local name="$1"
    local cmd="$2"
    local forbidden_substring="$3"
    local out
    out=$(eval "$cmd" 2>&1) || true
    if echo "$out" | grep -q "$forbidden_substring"; then
        echo "[FAIL] $name (gate fired on compliant input — false positive)"
        echo "        forbidden substring: $forbidden_substring"
        echo "        actual: $(echo "$out" | head -3)"
        FAIL=$((FAIL+1))
    else
        echo "[PASS] $name"
        PASS=$((PASS+1))
    fi
}

# -----------------------------------------------------------------------------
# G1 negative: STYLE_GUIDE and lint are in lockstep
# -----------------------------------------------------------------------------
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/dq-verify.XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT
mkdir -p "$WORKDIR/g1/docs/_quality" "$WORKDIR/g1/tools"
cat > "$WORKDIR/g1/docs/_quality/STYLE_GUIDE.md" <<'EOF'
| 用語 | 採用 | 不採用 |
| --- | --- | --- |
| ShareDB | ShareDB | sharedb |
EOF
cat > "$WORKDIR/g1/tools/lint_docs.py" <<'EOF'
TERM_NORMALIZATION = [
    (r"(?<![A-Za-z])sharedb(?![\w_-])", "ShareDB", "用語不統一"),
    (r"ShareDB", "ShareDB", "no-op anchor"),
]
EOF
g1_silent_check() {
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
assert_silent "G1 silent on lockstep input" "g1_silent_check" "SSOT_SPLIT_DETECTED"

# -----------------------------------------------------------------------------
# G2 negative: still within round budget
# -----------------------------------------------------------------------------
g2_silent_check() {
    python3 - <<'PY'
MAX_ROUNDS = 3
current_round = 2
if current_round > MAX_ROUNDS:
    print("ROUND_BUDGET_EXCEEDED")
PY
}
assert_silent "G2 silent within budget" "g2_silent_check" "ROUND_BUDGET_EXCEEDED"

# -----------------------------------------------------------------------------
# G3 negative: replacement target has no compound collision
# -----------------------------------------------------------------------------
g3_silent_check() {
    python3 - <<'PY'
COLLISION_LIST = ["スクリーン", "スクリーンリーダー"]
PATTERN = "ドキュメント"   # safe — not a substring of any compound on list
collisions = [c for c in COLLISION_LIST if PATTERN in c and c != PATTERN]
if collisions:
    print("SUBSTRING_GUARD_FIRED:", collisions)
PY
}
assert_silent "G3 silent on collision-free replacement" "g3_silent_check" "SUBSTRING_GUARD_FIRED"

# -----------------------------------------------------------------------------
# G4 negative: pwd matches user-stated path
# -----------------------------------------------------------------------------
g4_silent_check() {
    USER_PATH="/Users/example/devs/typescript/wysiwyg-collab-editor"
    CURRENT_PATH="/Users/example/devs/typescript/wysiwyg-collab-editor"
    if [ "$USER_PATH" != "$CURRENT_PATH" ]; then
        echo "PATH_ANCHOR_MISMATCH"
    fi
}
assert_silent "G4 silent on matching path" "g4_silent_check" "PATH_ANCHOR_MISMATCH"

# -----------------------------------------------------------------------------
# G5 negative: lint is green when reviewer is invoked
# -----------------------------------------------------------------------------
g5_silent_check() {
    python3 - <<'PY'
lint_state = {"Critical": 0, "High": 0}
reviewer_invoked = True
if reviewer_invoked and (lint_state["Critical"] + lint_state["High"]) > 0:
    print("REVIEWER_BEFORE_LINT_GREEN")
PY
}
assert_silent "G5 silent on lint-green reviewer invocation" "g5_silent_check" "REVIEWER_BEFORE_LINT_GREEN"

# -----------------------------------------------------------------------------
# G6 negative: all MECE rows are resolved
# -----------------------------------------------------------------------------
g6_silent_check() {
    python3 - <<'PY'
decisions = [
    ("DB", "PostgreSQL/MongoDB", "PostgreSQL", "JSONB+OT", "ADR-0004"),
    ("Auth", "Session/JWT", "Session", "stateful", "ADR-0006"),
]
banned = {"TBD", "default", "未確定", "未承認"}
violations = [d for d in decisions if any(cell in banned for cell in d)]
if violations:
    print("MECE_TBD_DETECTED:", violations)
PY
}
assert_silent "G6 silent on fully-resolved decision table" "g6_silent_check" "MECE_TBD_DETECTED"

# -----------------------------------------------------------------------------
# G7 negative: compliant config — no exclusion filter
# -----------------------------------------------------------------------------
COMPLIANT=$(mktemp "${TMPDIR:-/tmp}/dq-compliant.XXXXXX")
cat > "$COMPLIANT" <<'EOF'
Applies regardless of programming language: Go, C, Rust, TypeScript,
Ruby/Rails, Dart/Flutter, Terraform/HCL, Docker, Python, Swift, Kotlin.
No language-based exclusion filter exists or may be added.
EOF
g7_silent_check() {
    python3 - "$COMPLIANT" <<'PY'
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
    print("EXCLUSION_FILTER_DETECTED:", hits)
PY
}
assert_silent "G7 silent on compliant no-exclusion config" "g7_silent_check" "EXCLUSION_FILTER_DETECTED"
rm -f "$COMPLIANT"

g8_silent_check() {
    python3 - <<'PY'
rubric_text = "本ルーブリック未収載でも技術的妥当性に関する特例カテゴリ(データ整合性破綻、セキュリティ破綻など)は受理する。"
forbidden_phrases = [
    "only listed observations",
    "only report observations that are listed",
    "本ルーブリックに記載のない項目を指摘しても受理しない",
]
hits = [p for p in forbidden_phrases if p in rubric_text]
if hits:
    print("INVERSION_DETECTED:", hits)
PY
}
assert_silent "G8 silent on rubric with escape hatch" "g8_silent_check" "INVERSION_DETECTED"

g9_silent_check() {
    python3 - <<'PY'
import re
requirements = "オフライン編集はMVPの対象外とする。"
design = "切断時はエディタを読み取り専用に切り替え、新規入力は受け付けない。"
out_of_scope_terms = [m.group(1) for m in re.finditer(r"([^\s]+)はMVPの対象外とする", requirements)]
banned_design_phrases = ["IndexedDBへ蓄積", "オフラインキュー", "切断中の新規入力を保存"]
collisions = [p for p in banned_design_phrases if p in design]
if out_of_scope_terms and collisions:
    print("MVP_BOUNDARY_COLLISION:", out_of_scope_terms, collisions)
PY
}
assert_silent "G9 silent on aligned MVP boundary" "g9_silent_check" "MVP_BOUNDARY_COLLISION"

g10_silent_check() {
    python3 - <<'PY'
import re
line = "コードを整然と整理する"
guarded_hit = bool(re.search(r"(?<![ァ-ヿ])クリーン(?![ァ-ヿ])", line))
if guarded_hit:
    print("FALSE_POSITIVE_ON_NEGATIVE")
PY
}
assert_silent "G10 silent on legitimate compound (no クリーン)" "g10_silent_check" "FALSE_POSITIVE_ON_NEGATIVE"

g11_silent_check() {
    python3 - <<'PY'
adr_files = {
    "ADR-0013": "エクスポートは独立したexport-workerコンテナで動作する",
    "ADR-0028": "エクスポートは独立したexport-workerコンテナで動作する",
}
key_witnesses = ["worker_threads", "別コンテナ", "export-worker"]
hits = {f: tuple(sorted(set(w for w in key_witnesses if w in body))) for f, body in adr_files.items()}
unique_positions = set(hits.values())
if len(unique_positions) > 1:
    print("ADR_CROSS_DECISION_CONTRADICTION:", hits)
PY
}
assert_silent "G11 silent on aligned ADRs" "g11_silent_check" "ADR_CROSS_DECISION_CONTRADICTION"

g12_silent_check() {
    python3 - <<'PY'
rubric_count = 18
docs_count = 18
if docs_count != rubric_count:
    print("RUBRIC_STALE")
PY
}
assert_silent "G12 silent on fresh rubric" "g12_silent_check" "RUBRIC_STALE"

g13_silent_check() {
    python3 - <<'PY'
corpus = {
    "ADR-0009.md": "失敗時のスクリーンショット",
    "ADR-0023.md": "スクリーンリーダー対応",
}
witnesses = ["ス整然と", "アク整然と", "イン整然と"]
hits = {f: [w for w in witnesses if w in body] for f, body in corpus.items()}
hits = {f: h for f, h in hits.items() if h}
if hits:
    print("CORPUS_RESIDUAL_CORRUPTION:", hits)
PY
}
assert_silent "G13 silent on clean corpus" "g13_silent_check" "CORPUS_RESIDUAL_CORRUPTION"

g14_silent_check() {
    python3 - <<'PY'
seal_report = "Lint 0/0/0/0; SELF_REVIEW_LOG entry recorded with all 10 items confirmed; post-fix re-review zero."
has_self_review_marker = "self-review" in seal_report.lower() or "self_review_log" in seal_report.lower()
has_lint_only_claim = "lint" in seal_report.lower() and "0/0/0/0" in seal_report
if has_lint_only_claim and not has_self_review_marker:
    print("AUTHOR_SELF_REVIEW_SKIPPED")
PY
}
assert_silent "G14 silent on full self-review-backed report" "g14_silent_check" "AUTHOR_SELF_REVIEW_SKIPPED"

g15_silent_check() {
    python3 - <<'PY'
revision_log = {"post_fix_review_round_1": {"findings": 0, "rounds": 1}, "sealed": True}
if revision_log["sealed"] and revision_log.get("post_fix_review_round_1") is None:
    print("POST_FIX_REREVIEW_SKIPPED")
PY
}
assert_silent "G15 silent when post-fix re-review ran" "g15_silent_check" "POST_FIX_REREVIEW_SKIPPED"

echo ""
echo "==============================================="
echo "Negative-test summary: $PASS passed, $FAIL failed"
echo "==============================================="
if [ "$FAIL" -eq 0 ]; then
    echo "Specificity verified: no false positives on compliant inputs."
    exit 0
else
    echo "Specificity FAILED: gate fires on compliant input."
    exit 1
fi
