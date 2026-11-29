#!/bin/sh
# PDFのURLを空の一時ディレクトリに保存し、保存したパスを1行で出す。webgrabはPDFを扱わないので、
# Claude Codeはこのパスを Read ツールで開く。読み終えたら `fetch-pdf.sh --clean <パス>` で消す。
# 片付けをスクリプトに任せるのは、呼び出し側が `rm -rf "$(dirname "$p")"` と書くと、取得に
# 失敗して `$p` が空のとき今いるディレクトリを消してしまうため。
set -eu

# サンドボックスは TMPDIR の下にしか書けないので、/tmp 固定にしない。
base=${TMPDIR:-/tmp}
base=${base%/}

if [ "$#" -eq 2 ] && [ "$1" = "--clean" ]; then
  case "$2" in
    "$base"/webgrab-pdf.*/doc.pdf)
      dir=${2%/doc.pdf}
      # `*`は`/`にも合うので、`$base/webgrab-pdf.a/../../x/doc.pdf`のような抜け道を断る。
      case "${dir#"$base"/webgrab-pdf.}" in
        */* | "") echo "fetch-pdf.sh: 消せないパスです: $2" >&2; exit 2 ;;
      esac
      rm -rf -- "$dir"
      exit 0
      ;;
    *)
      echo "fetch-pdf.sh: fetch-pdf.sh が保存したパスだけを消せます: $2" >&2
      exit 2
      ;;
  esac
fi

if [ "$#" -ne 1 ]; then
  echo "usage: fetch-pdf.sh <URL> | fetch-pdf.sh --clean <保存したパス>" >&2
  exit 2
fi
case "$1" in
  http://* | https://*) ;;
  *)
    echo "fetch-pdf.sh: http/https のURLだけを受け付けます" >&2
    exit 2
    ;;
esac

dir=$(mktemp -d "$base/webgrab-pdf.XXXXXX")
if ! curl -fsSL --proto '=http,https' --proto-redir '=http,https' \
  --max-filesize 52428800 --max-time 60 -o "$dir/doc.pdf" -- "$1"; then
  rm -rf -- "$dir"
  echo "fetch-pdf.sh: 取得に失敗しました: $1" >&2
  exit 3
fi
echo "$dir/doc.pdf"
