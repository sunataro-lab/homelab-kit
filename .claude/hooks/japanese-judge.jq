# 日本語チェックの判定（japanese-stop.sh と japanese-interim.sh が共通で使う。判定の決まりはここだけに書く）
#
# 入力: 文字列の配列（assistant の地の文。text ブロック 1 つが 1 要素）
# 出力: {kind, snippet}。kind は ok / nojapanese / englishsentence。最初に引っかかった要素で決める
#
# 判定（コードブロック・インラインコード・URL を除いた本文で見る）
#   nojapanese      … 日本語（ひらがな・カタカナ・漢字）が 1 文字も無く、英字が 20 文字以上ある
#   englishsentence … 英単語 12 語以上が続く文がある
# 2026-11-27: ターン全体をつないで見ていたのを、text ブロックごとに見る形にした。
# ツールを呼ぶ前の短い途中報告（英語 1 文）が、同じターンの日本語のまとめに紛れて見逃されていたため。

def strip_code:
  gsub("```[\\s\\S]*?```"; " ")
  | gsub("`[^`\n]*`"; " ")
  | gsub("https?://[^\\s)）]+"; " ")
  | gsub(([8217] | implode); "'");

def sentence_re: "(?:[A-Za-z][A-Za-z'-]*[ ,]+){11,}[A-Za-z][A-Za-z'-]*";

def judge_one:
  strip_code as $b
  | if ($b | test("[\\p{Hiragana}\\p{Katakana}\\p{Han}]") | not) and ([$b | scan("[A-Za-z]")] | length) >= 20
    then {kind: "nojapanese", snippet: ($b | gsub("\\s+"; " ") | ltrimstr(" ") | .[0:40])}
    elif ($b | test(sentence_re))
    then {kind: "englishsentence", snippet: ([$b | scan(sentence_re)][0] | .[0:40])}
    else {kind: "ok", snippet: ""} end;

(map(judge_one) | map(select(.kind != "ok")) | first) // {kind: "ok", snippet: ""}
