/*
  Relational Cartography (rcft): sketch
  p5.js em modo instância. O texto da interface está no HTML (index.html),
  transparente, por cima do canvas: os nós e as linhas veem-se por baixo dele.

  Duas páginas usam este sketch:
    index.html          site (web e telemóvel), com o botão para o formulário
    installation.html   instalação: sem botão nem cursor, com QR code

  Parâmetros de URL (opcionais):
    ?scale=1.5      escala da interface e do desenho (ecrãs grandes)
    ?scale=auto     escala pelo lado menor do ecrã (por omissão na instalação nova)
    ?qr=0 / ?qr=1   esconde ou mostra o QR code
    ?mode=install   equivale a abrir installation.html
    ?debug=1        mostra o painel de diagnóstico desde o início
    ?flash=0 / =1   desliga ou liga o flash de palavra nova (ligado só na instalação)

  Teclas:
    espaço  pausa a deriva
    r       atualiza os dados
    d       mostra o painel de diagnóstico
    f       ecrã inteiro
    t       testa o flash (só o efeito visual, não mexe nos dados)
*/
(function () {
  const C = window.RCFT_CONFIG;
  const D = window.RCFT_DATA;

  const params = new URLSearchParams(location.search);
  const MODE = window.RCFT_MODE === "install" || params.get("mode") === "install" ? "install" : "web";
  // Escala: ?scale= ou automática (data.js). A automática acompanha a altura da
  // janela e é recalculada no resize (um iframe do Cargo começa sem tamanho).
  let SCALE = D.scale();
  const SHOW_QR = MODE === "install" ? params.get("qr") !== "0" : params.get("qr") === "1";

  document.documentElement.dataset.mode = MODE;

  // Dentro do Cargo, o botão abre a página das perguntas do rcft.cargo.site.
  if (window.top !== window.self && C.CONTRIBUTE_PAGE) {
    const btn = document.getElementById("contribute");
    if (btn) { btn.href = C.CONTRIBUTE_PAGE; btn.target = "_top"; }
  }
  if (MODE === "install") document.title = "Relational Cartography (rcft) - Installation";

  // Parâmetros visuais (iguais à versão original, multiplicados pela escala)
  let MOVE_AMT = 1 * SCALE;
  const NOISE_STEP = 0.001;
  let LABEL_OFFSET = 16 * SCALE;

  function applyScale() {
    if (D.scaleIsAuto()) SCALE = D.scale();
    MOVE_AMT = 1 * SCALE;
    LABEL_OFFSET = 16 * SCALE;
    document.documentElement.style.setProperty("--s", String(SCALE));
  }
  applyScale();
  const GRID_SPACING = 80;
  const NEW_RING_MS = 4000;     // anel que assinala uma palavra nova

  // Flash de ecrã inteiro quando entra uma palavra nova (por omissão só na instalação).
  // Um flash por atualização, e no máximo um a cada 3 segundos, mesmo que entrem
  // várias palavras de uma vez: evita sequências de flashes (fotossensibilidade).
  const FLASH = params.has("flash") ? params.get("flash") === "1" : MODE === "install";
  const FLASH_MS = 900;          // duração do desvanecimento
  const FLASH_PEAK = 0.9;        // opacidade inicial do branco
  const FLASH_MIN_GAP_MS = 3000;

  const el = {
    coords: document.getElementById("coords"),
    debug: document.getElementById("debug"),
    qr: document.getElementById("qr"),
    qrCode: document.getElementById("qr-code")
  };

  let nodes = [];
  let sameEdges = [];
  let diffEdges = [];
  let totalResponses = 0;

  // Clicar numa palavra (só no site, e só com data-inspect na página).
  const INSPECT = MODE === "web" && document.documentElement.hasAttribute("data-inspect");
  // Na instalação (sem rato), o próprio sistema inspeciona: com data-inspect="new"
  // só a palavra que acaba de chegar; com data-inspect="auto" também percorre o
  // arquivo de tempos a tempos (pré-visualização, preview-install.html).
  const AUTO = MODE === "install" && ["auto", "new"].includes(document.documentElement.dataset.inspect);
  const AUTO_CYCLE = AUTO && document.documentElement.dataset.inspect === "auto";
  let selected = null;
  let selEdges = null;   // { mineSame, mineDiff, restSame, restDiff }
  let paused = false;
  let flashAt = -Infinity;
  let firstLoadDone = false;
  let loading = false;
  let rowsCount = 0;
  let lastSource = "none";
  let lastSync = null;
  let lastError = null;

  let isMobile = false;
  let margin = 80 * SCALE;
  let baseRadius = 8 * SCALE;
  let labelSize = 10 * SCALE;
  let coordLines = 10;

  function capitalise(k) {
    return k.charAt(0).toUpperCase() + k.slice(1);
  }

  new p5(p => {
    class Node {
      constructor(key) {
        this.key = key;
        this.label = capitalise(key);
        this.f = 1;
        this.country = "";
        this.x = 0;
        this.y = 0;
        this.xoff = p.random(1000);
        this.yoff = p.random(2000);
        this.phase = p.random(p.TWO_PI);
        this.bornAt = null;
        this.lw = 0;
      }

      measure() {
        p.textSize(labelSize);
        this.lw = p.textWidth(this.label);
      }

      radius() {
        const pulse = this.f > 1 ? 1 + 0.15 * Math.sin(this.phase) : 1;
        return baseRadius * pulse * p.map(this.f, 1, 5, 1, 1.8);
      }

      // dt: fotogramas de 60 Hz decorridos. A deriva tem a mesma velocidade num
      // computador a 60 fps e num aparelho mais lento (Raspberry Pi).
      update(dt) {
        this.x += p.map(p.noise(this.xoff), 0, 1, -MOVE_AMT, MOVE_AMT) * dt;
        this.y += p.map(p.noise(this.yoff), 0, 1, -MOVE_AMT, MOVE_AMT) * dt;
        keepInside(this);
        this.xoff += NOISE_STEP * dt;
        this.yoff += NOISE_STEP * dt;
        if (this.f > 1) this.phase += 0.03 * this.f * dt;
      }
    }

    /*
      Palavras: os círculos e as etiquetas desenhados diretamente no canvas 2D,
      sem as chamadas do p5 por palavra (cor, tamanho de letra, push/pop), que
      com 100 palavras ocupavam quase metade do tempo de cada fotograma.
      Os círculos têm 1 px, ou 0.7 com uma palavra escolhida: é o que o site
      mostra desde que desenha as linhas em WebGL (no desenho traço a traço
      ficavam com a espessura das linhas, 0.3, e quase desapareciam no meio de
      tantas ligações). Tudo é branco, por isso desenhar primeiro todos os
      círculos e depois todas as etiquetas dá a mesma imagem.
    */
    const TAU = Math.PI * 2;
    function strokeCircle(ctx, x, y, d) {
      ctx.beginPath();
      ctx.arc(x, y, d / 2, 0, TAU);
      ctx.stroke();
    }

    function drawNodes(now) {
      const ctx = p.drawingContext;
      ctx.setLineDash([]);
      ctx.lineWidth = selected ? 0.7 * SCALE : 1;
      const DIM = "rgba(255,255,255," + (120 / 255) + ")";

      for (const n of nodes) {
        if (n.highlight) { n.bornAt = now; n.highlight = false; }
        const r = n.radius();
        ctx.strokeStyle = selected && selected !== n ? DIM : "#ffffff";
        strokeCircle(ctx, n.x, n.y, r);
        if (selected === n) {
          ctx.strokeStyle = "#ffffff";
          strokeCircle(ctx, n.x, n.y, r + 22 * SCALE);
        }
        if (n.bornAt !== null) {
          const t = (now - n.bornAt) / NEW_RING_MS;
          if (t >= 1) {
            n.bornAt = null;
          } else {
            const e = 1 - Math.pow(1 - t, 3);
            ctx.strokeStyle = "rgba(255,255,255," + (1 - t) + ")";
            strokeCircle(ctx, n.x, n.y, r + 48 * SCALE * e);
          }
        }
      }

      // Etiquetas: o tamanho de letra do p5 aplicado uma vez (mesma fonte).
      p.textSize(labelSize);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const n of nodes) {
        ctx.fillStyle = selected && selected !== n ? DIM : "#ffffff";
        ctx.fillText(n.label, n.x, n.y - LABEL_OFFSET);
      }
    }

    // ---------- Espaço disponível ----------

    /*
      Limites do centro do nó. Com a folha de mapa, o limite é a própria moldura
      (js/ui.js): a palavra pode chegar até ela, com a etiqueta e o círculo
      sempre do lado de dentro.
    */
    function bounds(n) {
      const pad = 3 * SCALE;
      const halfW = (n ? Math.max(n.radius() / 2, n.lw / 2) : 0) + pad;
      const b = {
        minX: margin + halfW,
        maxX: p.width - margin - halfW,
        minY: margin + LABEL_OFFSET + labelSize * 0.6 + pad,
        maxY: p.height - margin - (n ? n.radius() / 2 : 0) - pad
      };
      if (b.maxX < b.minX) b.minX = b.maxX = p.width / 2;
      if (b.maxY < b.minY) b.minY = b.maxY = p.height / 2;
      return b;
    }

    /*
      Os nós atravessam livremente as zonas de texto, como na versão original.
      Na moldura ficam encostados enquanto a deriva os empurrar para fora e só
      saem quando ela muda de sentido: com o tempo, as palavras juntam-se ao
      longo da moldura e nos cantos, pressionadas contra o limite do mapa.
    */
    function keepInside(n) {
      const b = bounds(n);
      n.x = p.constrain(n.x, b.minX, b.maxX);
      n.y = p.constrain(n.y, b.minY, b.maxY);
    }

    // Dentro do Cargo o iframe pode começar com tamanho zero. Enquanto o canvas
    // não tiver tamanho real, os nós ficam por colocar (e não se desenham).
    const MIN_SIZE = 50;
    function canvasReady() {
      return p.width >= MIN_SIZE && p.height >= MIN_SIZE;
    }

    function placeRandom(n) {
      if (!canvasReady()) { n.unplaced = true; return; }
      const b = bounds(n);
      n.x = p.random(b.minX, b.maxX);
      n.y = p.random(b.minY, b.maxY);
      n.unplaced = false;
    }

    // Distância da moldura às bordas, igual à de js/ui.js (na instalação, à escala).
    function frameInset() {
      const root = document.documentElement;
      if (root.dataset.ui !== "sheet") return null;
      const m = parseFloat(getComputedStyle(root).getPropertyValue("--m")) || 0;
      return Math.round(m * (MODE === "install" ? SCALE : 1));
    }

    function applyResponsive() {
      isMobile = D.narrow();
      // Com a interface de folha de mapa, as palavras vão até à moldura.
      const inset = frameInset();
      margin = inset !== null ? inset + 1 : (isMobile ? 6 : 80) * SCALE;
      baseRadius = (isMobile ? 7 : 8) * SCALE;
      labelSize = (isMobile ? 9 : 10) * SCALE;
      coordLines = isMobile ? 8 : 10;
      for (const n of nodes) n.measure();
    }

    // ---------- Dados ----------

    // Junta as respostas por palavra. Mantém os nós que já existem (e a sua
    // posição); só as palavras novas entram no mapa.
    function applyRows(rows, source) {
      // Ordem de chegada: a linha contínua atravessa as palavras por esta ordem.
      rows = rows
        .map((r, i) => [r, i])
        .sort((u, v) => {
          const a = u[0].ts, b = v[0].ts;
          if (a == null || b == null || a === b) return u[1] - v[1];
          return a - b;
        })
        .map(x => x[0]);
      const agg = new Map();
      for (const r of rows) {
        const key = r.word.toLowerCase();
        let a = agg.get(key);
        if (!a) {
          // País do primeiro respondente, como na versão original.
          a = { key, f: 0, country: D.normCountry(r.country), entries: [] };
          agg.set(key, a);
        }
        a.f++;
        a.entries.push({ ts: r.ts || null, country: D.normCountry(r.country) });
      }
      // Ordem de chegada da primeira vez que a palavra foi escrita (1 = a mais antiga).
      rows.forEach((r, i) => {
        const a = agg.get(r.word.toLowerCase());
        if (a && a.first === undefined) a.first = i + 1;
      });

      const existing = new Map(nodes.map(n => [n.key, n]));
      const next = [];
      let added = 0;
      let usedNext = false;
      let firstNew = null;
      for (const a of agg.values()) {
        let n = existing.get(a.key);
        if (!n) {
          n = new Node(a.key);
          n.measure();
          if (firstLoadDone && nextPos && !usedNext && canvasReady()) {
            // A primeira palavra nova nasce no ponto anunciado pelo QR.
            n.x = nextPos.x;
            n.y = nextPos.y;
            n.unplaced = false;
            usedNext = true;
          } else {
            placeRandom(n);
          }
          if (firstLoadDone) { n.bornAt = p.millis(); added++; if (!firstNew) firstNew = n; }
        }
        n.f = a.f;
        n.country = a.country;
        n.entries = a.entries;
        n.first = a.first;
        next.push(n);
      }

      nodes = next;
      totalResponses = rows.length;
      if (selected) {
        // A ficha acompanha os dados novos (por exemplo, mais uma repetição).
        selected = nodes.find(n => n.key === selected.key) || null;
        announceSelection();
      }
      if (usedNext) rollNextPos();
      if (added > 0 && FLASH) triggerFlash();
      if (firstNew) autoInspectNew(firstNew);
      buildEdges();
      rowsCount = rows.length;
      lastSource = source;
      firstLoadDone = true;
      updateCoords(true);

      // Para a interface do site: totais do corpus.
      const origins = new Set(rows.map(r => D.normCountry(r.country)).filter(Boolean)).size;
      const lastTs = rows.reduce((m, r) => (r.ts && r.ts > m ? r.ts : m), 0) || null;
      window.dispatchEvent(new CustomEvent("rcft:data", {
        detail: { responses: rows.length, words: nodes.length, origins, lastTs, source }
      }));
    }

    function buildEdges() {
      sameEdges = [];
      diffEdges = [];
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const pair = [nodes[i], nodes[j]];
          if (nodes[i].country === nodes[j].country) sameEdges.push(pair);
          else diffEdges.push(pair);
        }
      }
      partitionEdges();
    }

    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const rows = await D.fetchRows();
        if (rows.length === 0 && rowsCount > 0) {
          throw new Error("resposta vazia ignorada");
        }
        applyRows(D.withPending(rows), "network");
        lastError = null;
      } catch (e) {
        lastError = e && e.message ? e.message : String(e);
        console.warn("[rcft] falha ao atualizar:", lastError);
        // Sem dados nenhuns no ecrã: tenta outra vez mais cedo.
        if (!firstLoadDone) setTimeout(refresh, 5000);
      } finally {
        loading = false;
        lastSync = new Date();
        updateCoords(true);
        updateDebug();
        window.dispatchEvent(new CustomEvent("rcft:sync", {
          detail: { time: lastSync, ok: !lastError, source: lastSource }
        }));
      }
    }

    // ---------- Próximo ponto ----------

    /*
      Com o QR visível (instalação), o sistema sorteia antecipadamente o ponto
      onde a próxima palavra vai nascer e mostra-o na etiqueta do QR
      ("input -> x , y"). Quando chega uma palavra nova, a primeira nasce aí e é
      sorteado o ponto seguinte; se chegarem várias de uma vez, as outras ficam
      em pontos aleatórios. O ponto evita as bordas o suficiente para a
      etiqueta de qualquer palavra caber, para nascer exatamente onde foi anunciado.
    */
    let nextPos = null;

    function rollNextPos() {
      if (!SHOW_QR) return;
      if (!canvasReady()) { nextPos = null; updateQRLabel(); return; }
      // Dentro dos mesmos limites das palavras, com folga para uma etiqueta longa.
      const half = 60 * SCALE;
      const b = bounds(null);
      const minX = margin + half, maxX = Math.max(minX, p.width - margin - half);
      const minY = b.minY, maxY = Math.max(minY, b.maxY - baseRadius);
      nextPos = { x: p.random(minX, maxX), y: p.random(minY, maxY) };
      updateQRLabel();
    }

    function updateQRLabel() {
      // Instalação no sistema da folha: x e y em colunas, como na tabela.
      const qx = document.getElementById("qr-x"), qy = document.getElementById("qr-y");
      if (qx && qy) {
        qx.textContent = nextPos ? nextPos.x.toFixed(1) : "--";
        qy.textContent = nextPos ? nextPos.y.toFixed(1) : "--";
      }
      const c = document.getElementById("qr-coords");
      if (!c) return;
      c.textContent = nextPos
        ? `input -> ${nextPos.x.toFixed(1)} , ${nextPos.y.toFixed(1)}`
        : "input -> ...";
    }

    // ---------- Flash ----------

    function triggerFlash() {
      const now = p.millis();
      if (now - flashAt < FLASH_MIN_GAP_MS) return;
      flashAt = now;
    }

    // Branco por cima do campo, a desvanecer. Fica por baixo do texto HTML.
    function drawFlash(now) {
      const t = (now - flashAt) / FLASH_MS;
      if (t < 0 || t >= 1) return;
      const a = 255 * FLASH_PEAK * Math.pow(1 - t, 2);
      p.noStroke();
      p.fill(255, a);
      p.rect(0, 0, p.width, p.height);
    }

    // ---------- Desenho ----------

    // Grelha de 80 px a partir do centro: os eixos centrais são linhas da grelha,
    // e a graduação da moldura (js/ui.js) marca exatamente estas linhas.
    function cartesianGrid() {
      const cx = Math.round(p.width / 2), cy = Math.round(p.height / 2);
      p.push();
      p.stroke(255, 18);
      p.strokeWeight(0.5);
      for (let x = cx % GRID_SPACING; x <= p.width; x += GRID_SPACING) p.line(x, 0, x, p.height);
      for (let y = cy % GRID_SPACING; y <= p.height; y += GRID_SPACING) p.line(0, y, p.width, y);
      p.stroke(255, 35);
      p.strokeWeight(0.7);
      p.line(cx, 0, cx, p.height);
      p.line(0, cy, p.width, cy);
      p.pop();
    }

    /*
      Arestas: cada linha e cada traço do tracejado (8 / 5) é um segmento curto,
      como na versão original. Há três formas de os traçar, com a mesma imagem:
        "segments"  um stroke por segmento. Com aceleração gráfica (Chrome num
                    Mac, por exemplo) é a forma rápida.
        "gl"        pela placa gráfica (WebGL), num canvas por baixo do canvas do
                    p5: cada ligação é um só segmento e o tracejado é feito no
                    shader. Para aparelhos lentos (Raspberry Pi: 7 fps em
                    "segments" com 37 palavras a 1080p).
        "batched"   segmentos juntos em blocos de EDGE_BATCH, um stroke por bloco.
                    Sem aceleração gráfica (renderização por software) é 2 a 4
                    vezes mais rápida; com aceleração, um caminho com pedaços
                    espalhados pelo ecrã inteiro é rasterizado inteiro e o desenho
                    cai para poucos fps (medido: cerca de 4 fps num Mac).
      Ordem: se o browser tem WebGL pela placa gráfica, começa em "gl", que
      aguenta milhares de ligações (o grafo é completo: 400 palavras dão quase
      80 000 linhas); sem placa gráfica (WebGL por software, como SwiftShader ou
      llvmpipe), começa em "batched". Se a forma escolhida não passar de
      EDGE_PROBE_FPS, o sketch mede as outras, uma de cada vez, durante uns
      segundos; fica com a primeira que passe, ou com a mais rápida. Dois
      fotogramas seguidos de mais de um segundo bastam para passar à seguinte.
      Volta a medir quando o número de palavras cresce um quarto.
      ?edges=segments, ?edges=gl ou ?edges=batched fixa uma delas. O tracejado
      nativo (setLineDash) não é usado.
    */
    const EDGE_BATCH = 1000;
    const EDGE_PROBE_FPS = 30;
    const EDGE_MODES = ["segments", "gl", "batched"];
    const EDGE_PARAM = params.get("edges");
    const EDGE_FIXED = EDGE_MODES.includes(EDGE_PARAM);
    let edgeMode = EDGE_FIXED ? EDGE_PARAM : "segments";
    let edgeOrder = EDGE_MODES;
    const probe = EDGE_FIXED ? null : { ms: 0, mt: 0, frames: 0, slow: 0, fps: {}, words: 0, done: false };

    function edgeModeAvailable(m) {
      return m !== "gl" || !!getEdgeGL();
    }

    // Chamada no setup, com o #stage já na página.
    function chooseEdgeOrder() {
      if (EDGE_FIXED || C.EDGES !== "network") return;
      const g = getEdgeGL();
      edgeOrder = g && !g.software ? ["gl", "segments", "batched"] : ["batched", "segments", "gl"];
      edgeMode = edgeOrder.find(edgeModeAvailable);
    }

    function probeEdges(dtMs) {
      if (!probe || C.EDGES !== "network" || nodes.length < 2) return;
      if (probe.done) {
        if (nodes.length < probe.words * 1.25) return;
        // Volta a medir a partir da forma escolhida: se ainda passar, o ecrã
        // não chega a abrandar.
        Object.assign(probe, { ms: 0, mt: 0, frames: 0, slow: 0, fps: {}, done: false });
      }
      if (document.hidden || paused) { probe.ms = probe.mt = probe.frames = probe.slow = 0; return; }
      let fps;
      if (dtMs > 1000) {
        // Um fotograma de mais de um segundo pode ser um soluço; dois seguidos
        // querem dizer que esta forma não aguenta tantas linhas.
        if (++probe.slow < 2) return;
        fps = 1000 / dtMs;
      } else {
        probe.slow = 0;
        probe.ms += dtMs;
        if (probe.ms < 600) return;          // aquecimento de cada forma, não conta
        probe.mt += dtMs;
        probe.frames++;
        if (probe.mt < 2500) return;
        fps = probe.frames / (probe.mt / 1000);
      }
      probe.fps[edgeMode] = Math.round(fps * 10) / 10;
      probe.ms = probe.mt = probe.frames = probe.slow = 0;
      if (fps < EDGE_PROBE_FPS) {
        const next = edgeOrder.find(m => !(m in probe.fps) && edgeModeAvailable(m));
        if (next) { edgeMode = next; return; }
        // Nenhuma passa: a mais rápida (com a primeira da ordem se a diferença for pequena).
        let best = edgeMode;
        for (const m in probe.fps) if (probe.fps[m] > probe.fps[best]) best = m;
        const first = edgeOrder[0];
        if (first in probe.fps && probe.fps[best] <= probe.fps[first] * 1.1) best = first;
        edgeMode = best;
      }
      probe.done = true;
      probe.words = nodes.length;
    }

    // Com uma palavra escolhida: as ligações dela por cima, a branco e mais
    // grossas; as restantes esbatidas.
    function partitionEdges() {
      if (!selected) { selEdges = null; return; }
      const has = ([a, b]) => a === selected || b === selected;
      selEdges = {
        mineSame: sameEdges.filter(has), mineDiff: diffEdges.filter(has),
        restSame: sameEdges.filter(e => !has(e)), restDiff: diffEdges.filter(e => !has(e))
      };
    }

    function drawEdges() {
      if (edgeMode === "gl") {
        // As linhas WebGL têm 1 píxel: a espessura de 0.3 passa a opacidade,
        // como o canvas 2D faz com linhas mais finas do que um píxel. As
        // ligações da palavra escolhida (poucas, mais grossas) ficam no canvas 2D.
        const cov = Math.min(1, 0.3 * SCALE * p.pixelDensity());
        if (!selEdges) { getEdgeGL().draw([{ same: sameEdges, diff: diffEdges, alpha: cov }]); return; }
        getEdgeGL().draw([{ same: selEdges.restSame, diff: selEdges.restDiff, alpha: 0.22 * cov }]);
        strokeEdges(selEdges.mineSame, selEdges.mineDiff, "#ffffff", 0.7);
        return;
      }
      if (!selEdges) { strokeEdges(sameEdges, diffEdges, "#ffffff", 0.3); return; }
      strokeEdges(selEdges.restSame, selEdges.restDiff, "rgba(255,255,255,0.22)", 0.3);
      strokeEdges(selEdges.mineSame, selEdges.mineDiff, "#ffffff", 0.7);
    }

    /*
      Canvas WebGL das arestas (modo "gl"). Fica por baixo do canvas do p5, que
      passa a transparente: o azul do fundo é pintado aqui. Como tudo é branco
      sobre azul, a ordem das camadas não muda a imagem (a grelha e as palavras
      continuam no canvas do p5). Cada ligação é um segmento com a distância à
      primeira palavra em cada ponta; o shader descarta os píxeis dos intervalos,
      com o padrão 8 / 5 a começar na primeira palavra, como em "segments".
      undefined: ainda não criado; null: o browser não tem WebGL.
    */
    let edgeGL;

    function getEdgeGL() {
      if (edgeGL !== undefined) return edgeGL && !edgeGL.lost ? edgeGL : null;
      edgeGL = null;
      const stage = document.getElementById("stage");
      if (!stage) return null;
      const cv = document.createElement("canvas");
      cv.className = "edges-gl";
      cv.style.pointerEvents = "none";
      cv.style.display = "none";
      const gl = cv.getContext("webgl", {
        alpha: false, antialias: true, depth: false, stencil: false,
        preserveDrawingBuffer: false, powerPreference: "high-performance"
      });
      if (!gl) return null;
      // Para o painel de diagnóstico: a placa gráfica (V3D no Raspberry Pi;
      // SwiftShader ou llvmpipe quer dizer WebGL por software, lento).
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "?");
      const software = /swiftshader|llvmpipe|softpipe|software/i.test(renderer);

      const VS = `
        attribute vec3 a_p;
        uniform vec2 u_res;
        varying float v_d;
        void main() {
          v_d = a_p.z;
          gl_Position = vec4(a_p.x / u_res.x * 2.0 - 1.0, 1.0 - a_p.y / u_res.y * 2.0, 0.0, 1.0);
        }`;
      const FS = `
        #ifdef GL_FRAGMENT_PRECISION_HIGH
        precision highp float;
        #else
        precision mediump float;
        #endif
        uniform vec4 u_col;
        uniform vec2 u_dash;
        varying float v_d;
        void main() {
          if (u_dash.y > 0.0 && mod(v_d, u_dash.y) >= u_dash.x) discard;
          gl_FragColor = u_col;
        }`;
      let prog;
      try {
        const sh = (type, src) => {
          const s = gl.createShader(type);
          gl.shaderSource(s, src);
          gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
          return s;
        };
        prog = gl.createProgram();
        gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
        gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      } catch (e) {
        console.warn("[rcft] WebGL indisponível:", e && e.message ? e.message : e);
        return null;
      }
      const loc = {
        p: gl.getAttribLocation(prog, "a_p"),
        res: gl.getUniformLocation(prog, "u_res"),
        col: gl.getUniformLocation(prog, "u_col"),
        dash: gl.getUniformLocation(prog, "u_dash")
      };
      const vbo = gl.createBuffer();
      let buf = new Float32Array(6 * 1024);

      const api = {
        cv,
        renderer,
        software,
        lost: false,
        show(on) {
          const d = on ? "" : "none";
          if (cv.style.display !== d) cv.style.display = d;
        },
        // groups: [{ same, diff, alpha }]
        draw(groups) {
          const dpr = p.pixelDensity();
          const w = p.width, h = p.height;
          const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
          if (cv.width !== W || cv.height !== H) {
            cv.width = W; cv.height = H;
            cv.style.width = w + "px"; cv.style.height = h + "px";
          }
          api.show(true);
          gl.viewport(0, 0, W, H);
          gl.clearColor(0, 24 / 255, 1, 1);
          gl.clear(gl.COLOR_BUFFER_BIT);

          let n = 0;
          for (const g of groups) n += (g.same.length + g.diff.length) * 6;
          if (buf.length < n) buf = new Float32Array(Math.max(n, buf.length * 2));
          let o = 0;
          const ranges = [];
          for (const g of groups) {
            const s0 = o / 3;
            for (const [a, b] of g.same) {
              buf[o++] = a.x; buf[o++] = a.y; buf[o++] = 0;
              buf[o++] = b.x; buf[o++] = b.y; buf[o++] = 0;
            }
            const d0 = o / 3;
            for (const [a, b] of g.diff) {
              buf[o++] = a.x; buf[o++] = a.y; buf[o++] = 0;
              buf[o++] = b.x; buf[o++] = b.y; buf[o++] = Math.hypot(b.x - a.x, b.y - a.y);
            }
            ranges.push({ alpha: g.alpha, s0, sn: d0 - s0, d0, dn: o / 3 - d0 });
          }
          if (!o) return;

          gl.useProgram(prog);
          gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
          gl.bufferData(gl.ARRAY_BUFFER, buf.subarray(0, o), gl.DYNAMIC_DRAW);
          gl.enableVertexAttribArray(loc.p);
          gl.vertexAttribPointer(loc.p, 3, gl.FLOAT, false, 0, 0);
          gl.uniform2f(loc.res, w, h);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          for (const r of ranges) {
            gl.uniform4f(loc.col, 1, 1, 1, r.alpha);
            if (r.sn) {
              gl.uniform2f(loc.dash, 0, 0);
              gl.drawArrays(gl.LINES, r.s0, r.sn);
            }
            if (r.dn) {
              gl.uniform2f(loc.dash, 8 * SCALE, 13 * SCALE);
              gl.drawArrays(gl.LINES, r.d0, r.dn);
            }
          }
        }
      };

      // Se a placa gráfica perder o contexto, volta ao canvas 2D.
      cv.addEventListener("webglcontextlost", e => {
        e.preventDefault();
        api.lost = true;
        api.show(false);
        if (edgeMode === "gl") edgeMode = "segments";
      });

      stage.insertBefore(cv, stage.firstChild);
      edgeGL = api;
      return api;
    }

    function strokeEdges(sameList, diffList, color, width) {
      const ctx = p.drawingContext;
      ctx.strokeStyle = color;
      ctx.lineWidth = width * SCALE;
      ctx.setLineDash([]);
      const batched = edgeMode === "batched";

      let k = 0;
      if (batched) ctx.beginPath();
      const add = batched
        ? (x1, y1, x2, y2) => {
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            if (++k >= EDGE_BATCH) { ctx.stroke(); ctx.beginPath(); k = 0; }
          }
        : (x1, y1, x2, y2) => {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
          };

      for (const [a, b] of sameList) add(a.x, a.y, b.x, b.y);

      const dash = 8 * SCALE;
      const step = 13 * SCALE; // traço de 8 + intervalo de 5
      for (const [a, b] of diffList) {
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (!len) continue;
        const ux = dx / len, uy = dy / len;
        for (let t = 0; t < len; t += step) {
          const s = Math.min(dash, len - t);
          const sx = a.x + ux * t, sy = a.y + uy * t;
          add(sx, sy, sx + ux * s, sy + uy * s);
        }
      }
      if (batched && k > 0) ctx.stroke();
    }

    /*
      Linha contínua (config EDGES: "path"): uma só curva que atravessa as
      palavras por ordem de chegada. Cada troço é uma curva de Catmull-Rom
      convertida em Bézier cúbica; é contínuo se as duas palavras vêm do mesmo
      país e tracejado se não, como na legenda. Cada palavra nova prolonga a
      linha a partir do fim.
    */
    const PATH_TENSION = Number.isFinite(C.PATH_TENSION) ? C.PATH_TENSION : 1;

    function cubicPoints(a, c1, c2, b, n) {
      const out = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, u = 1 - t;
        out.push([
          u * u * u * a.x + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * b.x,
          u * u * u * a.y + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * b.y
        ]);
      }
      return out;
    }

    // Traça uma curva amostrada; tracejada com o padrão 8 / 5 do original,
    // em segmentos curtos independentes.
    function strokeSampled(ctx, pts, dashed) {
      if (!dashed) {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
        return;
      }
      const DASH = 8 * SCALE, GAP = 5 * SCALE;
      let carry = 0, on = true;
      for (let i = 1; i < pts.length; i++) {
        let [sx, sy] = pts[i - 1];
        const [x, y] = pts[i];
        let rem = Math.hypot(x - sx, y - sy);
        const ux = rem ? (x - sx) / rem : 0, uy = rem ? (y - sy) / rem : 0;
        while (rem > 0) {
          const need = (on ? DASH : GAP) - carry;
          const step = Math.min(need, rem);
          const ex = sx + ux * step, ey = sy + uy * step;
          if (on) { ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke(); }
          sx = ex; sy = ey; rem -= step; carry += step;
          if (carry >= (on ? DASH : GAP) - 1e-6) { carry = 0; on = !on; }
        }
      }
    }

    function drawPath() {
      const ns = nodes;
      if (ns.length < 2) return;
      const ctx = p.drawingContext;
      const k = PATH_TENSION / 6;
      ctx.strokeStyle = "rgba(255,255,255,0.95)";
      ctx.lineWidth = (isMobile ? 0.7 : 0.9) * SCALE;
      ctx.setLineDash([]);
      for (let i = 0; i + 1 < ns.length; i++) {
        const p0 = ns[Math.max(0, i - 1)], p1 = ns[i], p2 = ns[i + 1], p3 = ns[Math.min(ns.length - 1, i + 2)];
        const c1 = [p1.x + (p2.x - p0.x) * k, p1.y + (p2.y - p0.y) * k];
        const c2 = [p2.x - (p3.x - p1.x) * k, p2.y - (p3.y - p1.y) * k];
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const pts = cubicPoints(p1, c1, c2, p2, Math.max(12, Math.ceil(len / (10 * SCALE))));
        strokeSampled(ctx, pts, p1.country !== p2.country);
      }
    }

    let lastCoordsAt = 0;
    function updateCoords(force) {
      if (!el.coords) return;   // página sem painel de coordenadas (fundo do formulário)
      const now = performance.now();
      if (!force && now - lastCoordsAt < 100) return;
      lastCoordsAt = now;

      if (!nodes.length) {
        if (loading) el.coords.textContent = "loading responses";
        else if (!firstLoadDone && lastError) el.coords.textContent = "responses unavailable, retrying";
        else el.coords.textContent = "";
        return;
      }
      if (el.coords.dataset.format === "table") { updateCoordsTable(); return; }
      const start = Math.max(0, nodes.length - coordLines);
      el.coords.textContent = nodes
        .slice(start)
        .map(n => `${n.label} -> ${n.x.toFixed(1)} , ${n.y.toFixed(1)}`)
        .join("\n");
    }

    // Versão em tabela (palavra, x, y): linhas criadas uma vez e atualizadas.
    // Com data-mark-new, a linha de uma palavra acabada de chegar leva a classe
    // is-new enquanto o anel dura (a instalação inverte-a).
    let coordRows = [];
    function updateCoordsTable() {
      const lines = Math.min(nodes.length, parseInt(el.coords.dataset.lines, 10) || coordLines);
      const markNew = "markNew" in el.coords.dataset;
      if (coordRows.length !== lines) {
        el.coords.textContent = "";
        coordRows = [];
        for (let i = 0; i < lines; i++) {
          const row = document.createElement("div");
          row.className = "r-row";
          const cells = [0, 1, 2].map(() => row.appendChild(document.createElement("span")));
          cells.row = row;
          el.coords.appendChild(row);
          coordRows.push(cells);
        }
      }
      const start = nodes.length - lines;
      for (let i = 0; i < lines; i++) {
        const n = nodes[start + i];
        const cells = coordRows[i];
        const [w, x, y] = cells;
        if (w.textContent !== n.label) w.textContent = n.label;
        x.textContent = n.x.toFixed(1);
        y.textContent = n.y.toFixed(1);
        if (markNew) cells.row.classList.toggle("is-new", n.bornAt !== null || n.highlight === true);
      }
    }

    // Fotogramas por segundo contados em janelas de 1 s (o valor de p.frameRate()
    // é instantâneo e salta muito). No painel: média dos últimos 2 s e o valor
    // mais baixo dos últimos 10 s.
    let fpsFrames = 0, fpsT0 = 0;
    const fpsHist = [];
    function countFrame() {
      const t = performance.now();
      if (!fpsT0) fpsT0 = t;
      fpsFrames++;
      if (t - fpsT0 >= 1000) {
        fpsHist.push(fpsFrames * 1000 / (t - fpsT0));
        if (fpsHist.length > 10) fpsHist.shift();
        fpsFrames = 0;
        fpsT0 = t;
      }
    }
    // Tempo do código de cada fotograma (sem o que a placa gráfica faz depois),
    // média móvel: diz se o limite está no processador ou no desenho.
    let jsMs = 0;
    function jsLine() {
      return `${jsMs.toFixed(1)} ms per frame`;
    }
    function fpsLine() {
      if (!fpsHist.length) return "...";
      const last = fpsHist.slice(-2);
      const avg = last.reduce((a, b) => a + b, 0) / last.length;
      return `${Math.round(avg)}  (2 s average; lowest in 10 s: ${Math.round(Math.min(...fpsHist))})`;
    }

    function updateDebug() {
      if (!el.debug || el.debug.hidden) return;
      const t = lastSync ? lastSync.toLocaleTimeString() : "-";
      el.debug.textContent = [
        `mode       ${MODE}  scale ${SCALE}`,
        `source     ${lastSource}${loading ? " (updating)" : ""}`,
        `responses  ${rowsCount}`,
        `words      ${nodes.length}`,
        C.EDGES === "network"
          ? `edges      ${sameEdges.length + diffEdges.length} (same ${sameEdges.length} / different ${diffEdges.length})`
          : `path       ${Math.max(0, nodes.length - 1)} segments`,
        `drawing    ${edgeMode}${probe ? "  " + Object.entries(probe.fps).map(([k, v]) => k + " " + v + " fps").join(" / ") + (probe.done ? "" : " (measuring)") : " (fixed)"}`,
        `last sync  ${t}`,
        `error      ${lastError || "-"}`,
        `fps        ${fpsLine()}`,
        `code       ${jsLine()}`,
        `screen     ${window.innerWidth}x${window.innerHeight}  density ${p.pixelDensity()}`,
        `webgl      ${C.EDGES !== "network" ? "-" : getEdgeGL() ? getEdgeGL().renderer : "unavailable"}`,
        `version    ${window.RCFT_VERSION || "-"}`
      ].join("\n");
    }

    // "inverted": módulos brancos sobre o azul da peça (por omissão).
    // "light": módulos pretos sobre branco, para telemóveis que não leiam a versão invertida.
    const QR_STYLE = params.get("qrstyle") || C.QR_STYLE || "inverted";

    function buildQR() {
      if (!SHOW_QR || typeof window.qrcode !== "function") return;
      const url = C.QR_URL || new URL("./", location.href).href;
      const qr = window.qrcode(0, "M");
      qr.addData(url);
      qr.make();
      // Margem de 2 módulos dentro do quadrado (zona de silêncio exigida pela leitura).
      el.qrCode.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
      const svg = el.qrCode.querySelector("svg");
      const light = QR_STYLE === "light";
      if (svg) {
        svg.querySelectorAll("rect").forEach(r => r.setAttribute("fill", light ? "#ffffff" : "rgb(0,24,255)"));
        svg.querySelectorAll("path").forEach(path => path.setAttribute("fill", light ? "#000000" : "#ffffff"));
        svg.setAttribute("shape-rendering", "crispEdges");
        svg.setAttribute("aria-label", "QR code: " + url);
        svg.setAttribute("role", "img");
      }
      el.qr.dataset.style = light ? "light" : "inverted";
      el.qr.hidden = false;
    }

    // O QR tem 96 px (multiplicado por ?scale): o endereço das perguntas é mais
    // longo do que o do site e o código tem mais módulos.
    // Na instalação fica no canto inferior direito, nas margens do texto; no site
    // (se ativado com ?qr=1) fica por cima da legenda, à esquerda.
    function layoutQR() {
      if (!el.qr || el.qr.hidden) return;
      // Instalação no sistema da folha: o bloco do QR é posto pelo CSS (css/install.css).
      if (el.qr.classList.contains("i-qr")) return;
      const size = 96 * SCALE;
      const frame = 6 * SCALE;
      const m = 40 * SCALE;
      let x, y;
      el.qr.style.setProperty("--qr-size", size + "px");
      if (MODE === "install") {
        x = p.width - m - size;
        y = p.height - m - size;
        el.qr.style.left = "auto";
        el.qr.style.top = "auto";
        el.qr.style.right = (m - frame) + "px";
        el.qr.style.bottom = (m - frame) + "px";
      } else {
        const legendEl = document.getElementById("legend") || document.querySelector(".cartouche");
        const anchor = legendEl ? legendEl.getBoundingClientRect() : { top: p.height - 40 * SCALE };
        x = m;
        y = Math.max(m, anchor.top - 24 * SCALE - size);
        el.qr.style.left = (x - frame) + "px";
        el.qr.style.top = (y - frame) + "px";
        el.qr.style.right = "auto";
        el.qr.style.bottom = "auto";
      }
    }

    // ---------- Atualização automática ----------

    /*
      O GitHub Pages deixa os browsers guardarem as páginas até 10 minutos, e
      numa instalação ou num iframe ninguém força o recarregamento. A página
      compara a sua versão com version.json (pedido sem cache) e, se houver uma
      mais recente, recarrega-se com ?v= novo, que obriga a ir buscar tudo de novo.
      Só tenta uma vez por versão, para nunca entrar em ciclo.
    */
    const VERSION_CHECK_MS = 5 * 60 * 1000;

    // ---------- Escolha de uma palavra (site) ----------

    /*
      Clicar numa palavra abre a ficha dela (js/ui.js): ordem de chegada, data,
      origem e repetições. A palavra fica parada e marcada, as ligações dela
      destacam-se e o resto esbate. Fecha com outro clique, fora, ou com Esc.
      Só no site e com data-inspect na página; na instalação não há rato.
    */
    function nodeAt(mx, my) {
      const tol = (isMobile ? 14 : 8) * SCALE;
      let best = null, bestD = Infinity;
      for (const n of nodes) {
        const d = Math.hypot(mx - n.x, my - n.y);
        const ly = n.y - LABEL_OFFSET;
        const onLabel = Math.abs(mx - n.x) <= n.lw / 2 + tol / 2 &&
          Math.abs(my - ly) <= labelSize / 2 + tol / 2;
        if ((d <= n.radius() / 2 + tol || onLabel) && d < bestD) { best = n; bestD = d; }
      }
      return best;
    }

    function select(n) {
      if (selected === n) return;
      selected = n;
      partitionEdges();
      announceSelection();
    }

    function announceSelection() {
      const n = selected;
      window.dispatchEvent(new CustomEvent("rcft:select", {
        detail: n ? {
          word: n.label,
          x: n.x, y: n.y, r: n.radius() / 2, labelTop: n.y - LABEL_OFFSET - labelSize / 2,
          first: n.first, total: totalResponses,
          entries: n.entries || []
        } : null
      }));
    }

    function setupInspect(canvasEl) {
      if (!INSPECT) return;
      const pos = e => [e.clientX, e.clientY];
      canvasEl.addEventListener("click", e => {
        const n = nodeAt(...pos(e));
        select(n && n !== selected ? n : null);
      });
      canvasEl.addEventListener("pointermove", e => {
        if (e.pointerType !== "mouse") return;
        canvasEl.style.cursor = nodeAt(...pos(e)) ? "pointer" : "";
      });
      window.addEventListener("rcft:deselect", () => select(null));
    }

    // ---------- Inspeção automática (instalação) ----------

    /*
      Na instalação não há rato. Uma palavra nova é inspecionada logo que chega,
      durante AUTO_NEW_HOLD segundos, como um clique no site (palavra parada,
      ligações destacadas, as outras esbatidas, ficha ao lado), e depois o mapa
      volta ao normal (data-inspect="new", a instalação publicada).
      Com data-inspect="auto" o sistema também escolhe uma palavra de AUTO_EVERY
      em AUTO_EVERY segundos e mostra-a durante AUTO_HOLD segundos, das entradas
      mais antigas para as mais recentes, como quem lê o arquivo.
      ?every= e ?hold= (segundos) mudam os tempos.
    */
    const AUTO_EVERY = (parseFloat(params.get("every")) || 40) * 1000;
    const AUTO_HOLD = (parseFloat(params.get("hold")) || 8) * 1000;
    const AUTO_NEW_HOLD = 12000;
    let autoNext = AUTO_EVERY;   // em p.millis()
    let autoUntil = 0;
    let autoIdx = 0;

    function autoInspect(now) {
      if (!AUTO || !nodes.length) return;
      if (selected && now >= autoUntil) {
        select(null);
        autoNext = now + AUTO_EVERY;
      }
      if (AUTO_CYCLE && !selected && now >= autoNext) {
        const list = nodes.slice().sort((a, b) => (a.first || 0) - (b.first || 0));
        // Salta as palavras que estão por baixo dos blocos de texto (mal se veem).
        let pick = null;
        for (let k = 0; k < list.length && !pick; k++) {
          const n = list[(autoIdx + k) % list.length];
          if (!underBlock(n)) { pick = n; autoIdx += k; }
        }
        select(pick || list[autoIdx % list.length]);
        autoIdx++;
        autoUntil = now + AUTO_HOLD;
      }
    }

    function underBlock(n) {
      const pad = 24 * SCALE;
      return [...document.querySelectorAll(".cartouche, .i-panel")].some(e => {
        const r = e.getBoundingClientRect();
        return n.x > r.left - pad && n.x < r.right + pad && n.y > r.top - pad && n.y < r.bottom + pad;
      });
    }

    function autoInspectNew(n) {
      if (!AUTO) return;
      select(n);
      autoUntil = p.millis() + AUTO_NEW_HOLD;
    }

    // ---------- Ciclo p5 ----------

    p.setup = () => {
      const c = p.createCanvas(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
      c.parent("stage");
      setupInspect(c.elt);
      chooseEdgeOrder();
      // Dentro de um iframe (Cargo, ou a pré-visualização em embed.html na página
      // do projeto): só desenha enquanto está visível no ecrã, para não pesar a
      // página que o recebe. Num iframe que ocupa a janela inteira não muda nada.
      if (window.top !== window.self && "IntersectionObserver" in window) {
        new IntersectionObserver(entries => {
          if (entries[0].isIntersecting) p.loop(); else p.noLoop();
        }).observe(document.documentElement);
      }
      p.pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
      p.textFont("Helvetica");
      p.textAlign(p.CENTER, p.CENTER);

      buildQR();
      layoutQR();
      if (params.get("debug") === "1" && el.debug) el.debug.hidden = false;
      // Para testes: posições das palavras na consola (só com ?debug=1).
      if (params.get("debug") === "1") window.RCFT_NODES = () => nodes.map(n => ({ word: n.label, x: n.x, y: n.y, f: n.f }));
      // Para testes: muda a forma de desenhar as arestas e para a sonda.
      if (params.get("debug") === "1") window.RCFT_EDGES = m => {
        if (EDGE_MODES.includes(m) && edgeModeAvailable(m)) edgeMode = m;
        if (probe) { probe.done = true; probe.words = Infinity; }
        return edgeMode;
      };
      applyResponsive();
      rollNextPos();

      // Mostra logo a última versão guardada (e as respostas acabadas de enviar
      // a partir deste browser); a rede atualiza a seguir.
      const cached = D.loadCache();
      const startRows = D.withPending(cached ? cached.rows : []);
      if (startRows.length) applyRows(startRows, cached ? "cache" : "pending");

      // Assinala com o anel a palavra que a pessoa acabou de enviar.
      const justSent = D.recentPendingWords(3 * 60 * 1000);
      for (const n of nodes) {
        if (justSent.includes(n.key)) n.highlight = true;
      }
      updateCoords(true);

      refresh();
      setInterval(refresh, C.REFRESH_MS);
      setInterval(updateDebug, 500);
      setTimeout(D.checkVersion, 2000);
      setInterval(D.checkVersion, VERSION_CHECK_MS);
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) refresh();
      });
    };

    p.windowResized = () => {
      if (selected) select(null);
      const ow = p.width, oh = p.height;
      const wasReady = canvasReady();
      p.resizeCanvas(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
      applyScale();
      applyResponsive();
      layoutQR();
      rollNextPos();
      for (const n of nodes) {
        if (!wasReady || n.unplaced) {
          // O canvas acabou de ganhar tamanho: os nós aparecem já distribuídos.
          placeRandom(n);
        } else {
          n.x = n.x / ow * p.width;
          n.y = n.y / oh * p.height;
          keepInside(n);
        }
      }
    };

    p.draw = () => {
      const t0 = performance.now();
      try { frame(); } finally { jsMs += (performance.now() - t0 - jsMs) * 0.1; }
    };

    function frame() {
      // Salvaguarda: se o tamanho mudou sem evento de resize (iframes), ajusta.
      if (p.width !== Math.max(1, window.innerWidth) || p.height !== Math.max(1, window.innerHeight)) {
        p.windowResized();
      }

      const now = p.millis();
      // No modo "gl", o azul do fundo e as arestas estão no canvas WebGL por baixo.
      if (edgeMode === "gl" && !getEdgeGL()) edgeMode = "segments";
      const gl = edgeMode === "gl" && C.EDGES === "network";
      if (gl) p.clear();
      else {
        if (edgeGL) edgeGL.show(false);
        p.background(0, 24, 255);
      }
      if (!canvasReady()) return;

      cartesianGrid();
      if (C.EDGES === "network") drawEdges();
      else drawPath();
      probeEdges(p.deltaTime);
      countFrame();
      autoInspect(now);
      const dt = Math.min(4, Math.max(0, p.deltaTime / (1000 / 60)));
      if (!paused) for (const n of nodes) if (n !== selected) n.update(dt);
      drawNodes(now);
      drawFlash(now);
      updateCoords(false);
    }

    p.keyPressed = () => {
      // Não reage às teclas enquanto se escreve num campo (formulário).
      const a = document.activeElement;
      if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return;
      const k = String(p.key).toLowerCase();
      if (p.key === "Escape") { select(null); return; }
      if (p.key === " ") paused = !paused;
      else if (k === "r") refresh();
      else if (k === "d" && el.debug) { el.debug.hidden = !el.debug.hidden; updateDebug(); }
      else if (k === "f") p.fullscreen(!p.fullscreen());
      else if (k === "t") { flashAt = -Infinity; triggerFlash(); }
    };
  });
})();
