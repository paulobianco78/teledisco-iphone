# TeleDisco no iPhone (app web)

Página que roda no Safari do iPhone e acessa o canal do TeleDisco **direto no Telegram**,
sem precisar do PC ligado. Tudo é cifrado/decifrado no próprio iPhone (formato do
`rclone crypt`, testado contra o rclone real).

- `site/`: o app pronto (é isso que vai hospedado).
- `src/`: código. `node build.mjs` gera `site/` de novo (pasta `dist/`).
- `test/`: `node test/crypt.test.mjs` (compara com o rclone) e `node test/drive.test.mjs`
  (leitura, envio e importação pelo PC, ponta a ponta com um canal falso).

## Como funciona

- **Ver/baixar**: o app baixa a cópia do índice que o PC manda ao canal
  (`#teledisco-index`, a cada 10 min com o TeleDisco aberto e ao fechar) e lê as partes
  dos arquivos sob demanda.
- **Abrir em outro computador**: o mesmo app funciona em qualquer navegador (Chrome, Edge,
  Safari). No app, menu ⋯ → *Abrir em outro computador ou celular* dá o link; no PC, o botão
  *Conectar iPhone* tem *Copiar link*.
- **Mudar arquivos** (v2 da caixa de entrada): enviar, substituir, editar texto, renomear,
  mover, criar pasta e apagar. "Apagar" move para `Lixeira do TeleDisco/` (mesma pasta que o
  espelho de pastas do PC usa); dentro da lixeira há *Apagar de vez*. O PC nunca sobrescreve
  ao mover: se o nome de destino já existir, a mudança fica pendente.
- **Enviar**: o iPhone não mexe no índice. Ele envia as partes já cifradas e uma mensagem
  `#teledisco-inbox {json}` com a pasta e o nome (cifrados). O TeleDisco do PC
  (`teledisco/inbox.py`) incorpora esses envios ao abrir e a cada 2 min, manda um índice
  novo ao canal e só então apaga os avisos. Repetir é seguro (não duplica).
- **Primeiro acesso**: no PC, *Conectar iPhone* mostra um QR com `api_id`, `api_hash` e o
  canal. A sessão do Telegram e a senha de criptografia **não** vão no QR.

## Limites

- Arquivos salvos no PC nos últimos ~10 min antes de desligar podem não aparecer ainda.
- Arquivos são baixados inteiros antes de abrir (vídeos enormes > 1,5 GB podem não caber na memória).
- Envios e downloads param se o iPhone bloquear a tela ou trocar de app: mantenha aberto.
