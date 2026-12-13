#!/bin/zsh
# 一鍵同步 data.json -> data.js，並啟動本地伺服器開啟浪澄灣兩房走勢 Dashboard

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

PORT=8765

# 同步 data.json 至 data.js（確保直接雙擊 dashboard.html 亦保有最新紀錄）
if [ -f "data.json" ]; then
  /usr/bin/ruby -rjson -e '
    data = JSON.parse(File.read("data.json", encoding: "UTF-8"))
    header = "// 由 data.json 同步生成，供直接雙擊 dashboard.html（file://）時免受 CORS 限制讀取。\n"
    File.write("data.js", header + "window.LONG_BEACH_DATA = " + JSON.pretty_generate(data) + ";\n", encoding: "UTF-8")
  '
fi

echo "正在啟動浪澄灣兩房走勢 Dashboard：http://127.0.0.1:${PORT}/dashboard.html"
echo "按 Ctrl + C 可停止本地伺服器。"

# 延遲 1 秒自動開啟瀏覽器
(sleep 1 && open "http://127.0.0.1:${PORT}/dashboard.html") &

/usr/bin/ruby -rwebrick -e '
  server = WEBrick::HTTPServer.new(
    Port: ARGV[0].to_i,
    BindAddress: "127.0.0.1",
    DocumentRoot: Dir.pwd,
    AccessLog: []
  )
  trap("INT") { server.shutdown }
  trap("TERM") { server.shutdown }
  server.start
' "${PORT}"
