/*
  Relational Cartography (rcft): configuração
  Este é o único ficheiro que normalmente é preciso editar.
*/
window.RCFT_CONFIG = {
  // Leitura das respostas: Apps Script "rcft endpoint" (apps-script/Code.gs),
  // implementado a 7/10/2026. Devolve [{ ts, country, word }], com cache de 20 s.
  READ_URL:
    "https://script.google.com/macros/s/AKfycbxmnDCOgJxJQ1NKyJaY1wZNU1ERVZaExmIrOgJNlAzpPZ_Q_LXjOgOHgqugtdaNjV4W/exec",

  // Escrita das respostas: o mesmo endereço (POST).
  // Endpoint antigo, ainda ativo: https://script.google.com/macros/s/AKfycbzViiA5v7CGS_Zf6RmDPooutllV09gOZMSJxEZlaXnSttFWDhdb8vFUGvVO7ysaiIDV/exec
  WRITE_URL:
    "https://script.google.com/macros/s/AKfycbxmnDCOgJxJQ1NKyJaY1wZNU1ERVZaExmIrOgJNlAzpPZ_Q_LXjOgOHgqugtdaNjV4W/exec",

  // "post":   envio POST com resposta JSON (apps-script/Code.gs deste repositório).
  // "legacy": envio GET com os seis campos, para o endpoint antigo indicado acima.
  WRITE_MODE: "post",

  // Desenho das ligações:
  //   "path"     uma só linha curva que atravessa as palavras por ordem de chegada
  //   "network"  todas as palavras ligadas a todas por linhas retas (versão anterior)
  EDGES: "network",

  // Tensão da linha curva: 1 suave; valores maiores soltam a curva (laçadas).
  PATH_TENSION: 1,

  // Intervalo entre atualizações do mapa (ms).
  REFRESH_MS: 30000,

  // Tempo máximo de espera por uma resposta do Apps Script (ms).
  FETCH_TIMEOUT_MS: 45000,

  // Endereço para onde aponta o QR code da instalação: a página das perguntas
  // dentro do site do Cargo.
  QR_URL: "https://rcft.cargo.site/contribute",

  // Página principal do site no Cargo. Quando o formulário está dentro do Cargo,
  // é para aqui que volta depois do envio e quando se fecha o formulário.
  SITE_URL: "https://rcft.cargo.site/",

  // Página das perguntas no Cargo. Quando o mapa está dentro do Cargo, o botão
  // "Contribute a response" abre esta página na janela inteira.
  CONTRIBUTE_PAGE: "https://rcft.cargo.site/contribute",

  // Aspeto do QR code: "inverted" (branco sobre o azul) ou "light" (preto sobre branco).
  QR_STYLE: "inverted",

  // Tamanho do desenho na instalação (texto, palavras, linhas, moldura e QR),
  // multiplicado pela escala automática: 1 é o tamanho de origem, 0.8 é 80%.
  // Muda o ecrã da instalação sem mexer no Raspberry Pi (recarrega sozinho).
  // ?scale= no endereço tem prioridade.
  INSTALL_SIZE: 0.7
};
