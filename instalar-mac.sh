#!/bin/bash
# Instala (ou atualiza) o Conector do WhatsApp do Consultorio Psi no Mac.
# Uso, no Terminal:  curl -fsSL https://github.com/t3carmo2-glitch/consultorio-conector/releases/latest/download/instalar-mac.sh | bash
# Para remover:      curl -fsSL https://github.com/t3carmo2-glitch/consultorio-conector/releases/latest/download/instalar-mac.sh | bash -s -- remover
# Nao pede senha de administrador: tudo fica na pasta do usuario.
set -e
VNODE="v22.24.0"
DIR="$HOME/Library/Application Support/ConsultorioPsiConector"
LABEL="br.com.consultoriopsi.conector"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BASE="https://github.com/t3carmo2-glitch/consultorio-conector/releases/latest/download"
UIDN="$(id -u)"

echo ""
echo "  =========================================="
echo "   Conector do WhatsApp - Consultorio Psi"
echo "  =========================================="
echo ""
if [ "$(uname)" != "Darwin" ]; then echo "  Este instalador e so para Mac."; exit 1; fi

parar() {
  curl -s -m 3 -X POST -H "x-local: 1" http://127.0.0.1:47123/parar >/dev/null 2>&1 || true
  launchctl bootout "gui/$UIDN/$LABEL" >/dev/null 2>&1 || launchctl unload "$PLIST" >/dev/null 2>&1 || true
  sleep 1
}

if [ "$1" = "remover" ]; then
  parar
  rm -f "$PLIST"
  rm -rf "$DIR"
  echo "  Conector removido deste Mac."
  echo ""
  exit 0
fi

case "$(uname -m)" in
  arm64) ARQ=arm64 ;;
  x86_64) ARQ=x64 ;;
  *) echo "  Processador nao suportado: $(uname -m)"; exit 1 ;;
esac

echo "  Instalando..."
parar
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"

if [ ! -x "$DIR/node/bin/node" ] || [ "$("$DIR/node/bin/node" -v 2>/dev/null)" != "$VNODE" ]; then
  echo "  Baixando o motor do Conector (50 MB, so na primeira vez)..."
  TMP="$(mktemp -d)"
  ARQV="node-$VNODE-darwin-$ARQ.tar.gz"
  curl -fL --progress-bar "https://nodejs.org/dist/$VNODE/$ARQV" -o "$TMP/$ARQV"
  curl -fsSL "https://nodejs.org/dist/$VNODE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  ( cd "$TMP" && grep " $ARQV\$" SHASUMS256.txt | shasum -a 256 -c - >/dev/null ) || { echo "  O arquivo baixado veio com defeito. Rode o comando de novo."; rm -rf "$TMP"; exit 1; }
  rm -rf "$DIR/node"; mkdir -p "$DIR/node"
  tar -xzf "$TMP/$ARQV" -C "$DIR/node" --strip-components=1
  rm -rf "$TMP"
fi

echo "  Baixando o Conector..."
curl -fsSL "$BASE/conector.cjs" -o "$DIR/conector.cjs.novo"
mv "$DIR/conector.cjs.novo" "$DIR/conector.cjs"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$DIR/node/bin/node</string>
    <string>$DIR/conector.cjs</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>$DIR/erros.txt</string>
</dict>
</plist>
EOF

launchctl bootstrap "gui/$UIDN" "$PLIST" >/dev/null 2>&1 || launchctl load -w "$PLIST" >/dev/null 2>&1 || true

OK=""
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -s -m 2 http://127.0.0.1:47123/ping | grep -q '"ok":true'; then OK=1; break; fi
  sleep 1
done

echo ""
if [ -n "$OK" ]; then
  echo "  PRONTO! O Conector esta ligado e vai ligar sozinho"
  echo "  sempre que o Mac for ligado."
else
  echo "  Instalado. Ele ainda esta ligando: espere 1 minuto."
fi
echo ""
echo "  Agora volte para o app do Consultorio no Google Chrome,"
echo "  aba Configuracoes > Mensagens, e leia o QR Code"
echo "  com o WhatsApp do seu celular."
echo ""
echo "  Pode fechar esta janela."
echo ""
