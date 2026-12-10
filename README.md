# Conector do WhatsApp · Consultório Psi

Programa para Windows que liga o WhatsApp da psicóloga ao app **Consultório Psi** e envia, no horário certo, os lembretes e as mensagens programadas no app.

**Baixar:** [Conector-Consultorio-Psi.exe](https://github.com/t3carmo2-glitch/consultorio-conector/releases/latest/download/Conector-Consultorio-Psi.exe)

## Como funciona
- Roda só no computador da pessoa e só aceita pedidos do site do Consultório (`127.0.0.1:47123`).
- A sessão do WhatsApp, a fila de mensagens e as conversas com pacientes ficam só neste computador.
- Envia com calma: uma mensagem por vez, 25 a 60 segundos entre elas, no máximo 60 por dia, das 8h às 20h30.

## Aviso
Usa uma ligação **não oficial** com o WhatsApp (biblioteca [Baileys](https://github.com/WhiskeySockets/Baileys)). Existe um risco, baixo, de o WhatsApp bloquear o número.

## Montar
```
npm install
node build.mjs --exe
```

## Mac

No Terminal do Mac (sem senha de administrador):

```
curl -fsSL https://github.com/t3carmo2-glitch/consultorio-conector/releases/latest/download/instalar-mac.sh | bash
```

Para remover: o mesmo comando com `| bash -s -- remover` no fim.
