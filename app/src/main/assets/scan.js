(function () {
  const status = document.querySelector("#status");
  const canvas = document.querySelector("#view");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const liveVideo = document.querySelector("#liveVideo");
  const bar = document.querySelector("#bar");
  const diagBox = document.querySelector("#diagnostics");
  const file = document.querySelector("#file");
  const video = document.querySelector("#vid");
  const hi = document.createElement("canvas");
  const hiCtx = hi.getContext("2d", { willReadFrequently: true });

  let liveStream = null, liveRun = false, liveBusy = false, lastPresented = -1, startedAt = 0, cameraGeneration = 0, nativeAttempted = false;
  let vd04 = null, lastHud = 0, cameraInfo = "", lastOutline = null, lastOutlineAt = 0, alignmentHint = null;
  const stats = {
    frames: 0, located: 0, accepted: 0, headerDetected: 0, duplicates: 0, tiles: 0, firstPacketMs: null,
    locateMs: [], decodeMs: []
  };

  function setStatus(text) { status.textContent = text; }
  function setBar(pct) { bar.style.width = Math.max(0, Math.min(100, pct)) + "%"; }
  function drawOutline(points, accepted) {
    const now = Date.now();
    if (lastOutline && now - lastOutlineAt < 700) {
      points = points.map((p, i) => ({x: lastOutline[i].x * 0.65 + p.x * 0.35, y: lastOutline[i].y * 0.65 + p.y * 0.35}));
    }
    lastOutline = points; lastOutlineAt = now;
    ctx.save();
    ctx.strokeStyle = accepted ? "#7dcea0" : "#e0b15a";
    ctx.lineWidth = Math.max(4, canvas.width / 180);
    ctx.lineJoin = "round";
    ctx.beginPath();
    points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.closePath(); ctx.stroke(); ctx.restore();
  }
  function humanBytes(n) {
    if (n < 1024) return n + " байт";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " КБ";
    return (n / (1024 * 1024)).toFixed(2) + " МБ";
  }
  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  }
  function progressVd04() {
    if (!vd04) return "Ищу код на экране.";
    const pct = Math.floor(100 * vd04.decoder.have / vd04.k);
    setBar(pct);
    const elapsed = (Date.now() - startedAt) / 1000;
    const got = Math.min(vd04.fileSize, vd04.decoder.have * vd04.symbolSize);
    const speed = elapsed > 0.4 ? Math.round(got * 8 / elapsed) : 0;
    return vd04.name + " · " + humanBytes(vd04.fileSize) + "\nСобрано " + vd04.decoder.have + " из " + vd04.k + " частей · " + pct + "%\nТемп сбора около " + speed + " бит/с; проверка файла — после приёма.";
  }
  function resetVd04() { vd04 = null; setBar(0); }
  function hud(force) {
    const now = Date.now();
    if (!force && now - lastHud < 250) return;
    lastHud = now;
    diagBox.textContent =
      "Кадры: " + stats.frames + "; найдено: " + stats.located + "; принято: " + stats.accepted +
      "; признаки заголовка без принятия: " + stats.headerDetected +
      "; плитки: " + stats.tiles + "; повторы: " + stats.duplicates +
      (stats.firstPacketMs != null ? "; первый пакет: " + stats.firstPacketMs + " мс" : "") +
      "\nПоиск p50/p95: " + percentile(stats.locateMs, 0.5).toFixed(1) + "/" + percentile(stats.locateMs, 0.95).toFixed(1) +
      " мс; decode p50/p95: " + percentile(stats.decodeMs, 0.5).toFixed(1) + "/" + percentile(stats.decodeMs, 0.95).toFixed(1) + " мс" +
      (cameraInfo ? "\n" + cameraInfo : "");
    if (window.AndroidBridge && AndroidBridge.diagnostic) {
      AndroidBridge.diagnostic("scan", stats.frames, stats.located, stats.headerDetected, stats.accepted);
    }
  }

  async function finishVd04() {
    const out = vd04.decoder.assemble();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", out)), x => x.toString(16).padStart(2, "0")).join("");
    if (hash !== vd04.hash) throw new Error("Проверка файла не прошла");
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    const kbps = Math.round(vd04.fileSize * 8 / Math.max(0.001, (Date.now() - startedAt) / 1000));
    setBar(100);
    setStatus("Готово: " + vd04.name + ".\nФайл совпал с контрольной суммой за " + elapsed + " с, около " + kbps + " полезных бит/с.");
    if (window.AndroidBridge) {
      const save = document.createElement("button");
      save.textContent = "Сохранить файл";
      save.onclick = () => {
        const parts = [];
        for (let i = 0; i < out.length; i += 8192) parts.push(String.fromCharCode(...out.subarray(i, i + 8192)));
        AndroidBridge.save(btoa(parts.join("")), vd04.name);
      };
      status.append("\n", save);
    } else {
      const a = document.createElement("a");
      a.textContent = "Скачать файл";
      a.href = URL.createObjectURL(new Blob([out], { type: "application/octet-stream" }));
      a.download = vd04.name;
      status.append("\n", a);
    }
    try { renderPreview(out, vd04.name); } catch (e) { console.error(e); }
  }

  function grab(source, maxW) {
    const w = source.videoWidth, h = source.videoHeight;
    if (!w || !h) return null;
    const width = Math.min(maxW, w);
    const height = Math.round(width * h / w);
    const target = maxW > 960 ? hi : canvas;
    const tctx = maxW > 960 ? hiCtx : ctx;
    if (target.width !== width || target.height !== height) { target.width = width; target.height = height; }
    tctx.drawImage(source, 0, 0, width, height);
    return { width, height, data: tctx.getImageData(0, 0, width, height).data, scale: width / w };
  }

  function acceptHeader(header) {
    if (!vd04) {
      vd04 = {
        session: header.session, k: header.k, symbolSize: header.symbolSize, fileSize: header.fileSize,
        name: header.name, hash: header.hash, fecMode: (header.flags || 0) & 240,
        decoder: new VTProtocol.FountainDecoder(header.k, header.symbolSize, header.fileSize)
      };
      stats.firstPacketMs = Date.now() - startedAt;
    } else if (vd04.session !== header.session || vd04.hash !== header.hash || vd04.k !== header.k ||
               vd04.symbolSize !== header.symbolSize || vd04.fileSize !== header.fileSize ||
               vd04.fecMode !== ((header.flags || 0) & 240)) {
      return false;
    }
    const before = vd04.decoder.have;
    const added = vd04.decoder.add(header.esi, header.payload, header.session, header.flags || 0);
    if (!added && vd04.decoder.have === before) stats.duplicates++;
    else stats.accepted++;
    return true;
  }

  function acceptDecoded(decoded) {
    if (!decoded || !decoded.ok) return false;
    if (decoded.tiles && decoded.tiles.length) {
      let any = false;
      for (const tile of decoded.tiles) {
        stats.tiles++;
        any = acceptHeader(tile) || any;
      }
      return any;
    }
    return acceptHeader(decoded.header);
  }

  function decodeLocated(locateFrame, hiFrame, points) {
    const t0 = performance.now();
    let decoded = null, sawHeader = false;
    if (hiFrame) {
      const scale = hiFrame.width / locateFrame.width;
      const hiPoints = points.map(p => ({ x: p.x * scale, y: p.y * scale }));
      const hint = alignmentHint && alignmentHint.width === hiFrame.width && alignmentHint.height === hiFrame.height ? alignmentHint : null;
      decoded = VTProtocol.decodeVd04Frame(hiFrame.data, hiFrame.width, hiFrame.height, hiPoints, 2, hint);
      sawHeader = !!(decoded && decoded.headerProbe);
      if (decoded && decoded.ok && decoded.alignment) alignmentHint = {...decoded.alignment, width:hiFrame.width, height:hiFrame.height};
    }
    if (!decoded || !decoded.ok) {
      const hint = alignmentHint && alignmentHint.width === locateFrame.width && alignmentHint.height === locateFrame.height ? alignmentHint : null;
      decoded = VTProtocol.decodeVd04Frame(locateFrame.data, locateFrame.width, locateFrame.height, points, 2, hint);
      sawHeader = sawHeader || !!(decoded && decoded.headerProbe);
      if (decoded && decoded.ok && decoded.alignment) alignmentHint = {...decoded.alignment, width:locateFrame.width, height:locateFrame.height};
    }
    if (decoded && !decoded.ok && sawHeader) decoded.headerProbe = true;
    stats.decodeMs.push(performance.now() - t0);
    if (stats.decodeMs.length > 120) stats.decodeMs.shift();
    return decoded;
  }

  async function maybeFinish() {
    if (vd04 && vd04.decoder.complete()) {
      liveRun = false;
      if (liveStream) liveStream.getTracks().forEach(t => t.stop());
      liveStream = null;
      if (window.AndroidBridge && AndroidBridge.stopNative) AndroidBridge.stopNative();
      await finishVd04();
      return true;
    }
    return false;
  }

  async function processFrame(frameId) {
    const locateFrame = grab(liveVideo, 960);
    if (!locateFrame) return;
    stats.frames++;
    const t0 = performance.now();
    const found = VTLocate.locateVd04(locateFrame.data, locateFrame.width, locateFrame.height);
    stats.locateMs.push(performance.now() - t0);
    if (stats.locateMs.length > 120) stats.locateMs.shift();
    if (found.points) {
      stats.located++;
      const hiFrame = liveVideo.videoWidth > 960 ? grab(liveVideo, Math.min(1600, liveVideo.videoWidth)) : null;
      const decoded = decodeLocated(locateFrame, hiFrame, found.points);
      if (acceptDecoded(decoded)) {
        setStatus("Поймал «" + (vd04 ? vd04.name : decoded.header.name) + "».\n" + progressVd04());
        drawOutline(found.points, true);
        if (await maybeFinish()) return;
        hud();
        return;
      }
      drawOutline(found.points, false);
      if (decoded && decoded.headerProbe) stats.headerDetected++;
      const state = decoded && decoded.headerProbe ? "Данные видны, но проверка блока не прошла" : "Метки найдены, но данные пока не читаются";
      setStatus(vd04 ? state + ".\n" + progressVd04() : state + " — попробуйте увеличить код на экране.\nПринято частей: 0.");
      hud();
      return;
    }
    const side = Math.min(locateFrame.width, locateFrame.height);
    const sx = (locateFrame.width - side) / 2, sy = (locateFrame.height - side) / 2;
    const tmp = document.createElement("canvas");
    tmp.width = 600; tmp.height = 600;
    const tctx = tmp.getContext("2d", { willReadFrequently: true });
    tctx.drawImage(canvas, sx, sy, side, side, 0, 0, 600, 600);
    const square = tctx.getImageData(0, 0, 600, 600).data;
    const legacy = VTLegacy.locate(square, 600, 600);
    if (legacy.points) {
      const idx = VTLegacy.acceptFrame(VTLegacy.decodeVideoFrame(square, legacy.points), frameId);
      if (idx !== undefined) setStatus("Принял часть старого квадратного кода.\n" + VTLegacy.liveProgress());
      else setStatus("Вижу квадратный код, но кадр пока не читается. Держите телефон ровнее.");
      if (VTLegacy.ready()) {
        liveRun = false;
        if (liveStream) liveStream.getTracks().forEach(t => t.stop());
        liveStream = null;
        await VTLegacy.finish();
      }
      hud();
      return;
    }
    setStatus(vd04 ? progressVd04() : "Ищу угловые метки. Поместите код в кадр целиком, без спешки.");
    hud();
  }

  function schedule() {
    if (!liveRun) return;
    if (typeof liveVideo.requestVideoFrameCallback === "function") {
      liveVideo.requestVideoFrameCallback(async (now, metadata) => {
        if (!liveRun) return;
        const id = Number.isInteger(metadata.presentedFrames) ? metadata.presentedFrames : lastPresented + 1;
        if (id !== lastPresented && !liveBusy) {
          lastPresented = id;
          liveBusy = true;
          try { await processFrame(id); }
          catch (e) { setStatus("Сбой сканирования: " + e); }
          finally { liveBusy = false; hud(); }
        }
        schedule();
      });
    } else {
      requestAnimationFrame(async () => {
        if (!liveRun || liveBusy) { schedule(); return; }
        liveBusy = true;
        try { await processFrame(stats.frames + 1); }
        catch (e) { setStatus("Сбой сканирования: " + e); }
        finally { liveBusy = false; schedule(); }
      });
    }
  }

  async function tuneCamera(stream) {
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    const advanced = [];
    if (caps.focusMode && caps.focusMode.includes("continuous")) advanced.push({ focusMode: "continuous" });
    if (caps.exposureMode && caps.exposureMode.includes("continuous")) advanced.push({ exposureMode: "continuous" });
    if (caps.whiteBalanceMode && caps.whiteBalanceMode.includes("continuous")) advanced.push({ whiteBalanceMode: "continuous" });
    try { if (advanced.length) await track.applyConstraints({ advanced }); } catch (e) { console.warn(e); }
    const settings = track.getSettings ? track.getSettings() : {};
    cameraInfo = "Камера: " + (settings.width || "?") + "×" + (settings.height || "?") +
      " · " + (settings.frameRate || "?") + " кадр/с" +
      (settings.focusMode ? " · фокус " + settings.focusMode : "") +
      (settings.exposureMode ? " · экспозиция " + settings.exposureMode : "");
  }

  async function startWebCamera() {
    const generation = cameraGeneration;
    if (nativeAttempted && window.AndroidBridge && AndroidBridge.stopNative) {
      AndroidBridge.stopNative();
      nativeAttempted = false;
      await new Promise(resolve => setTimeout(resolve, 350));
      if (generation !== cameraGeneration) return;
    }
    if (liveStream) liveStream.getTracks().forEach(t => t.stop());
    VTLegacy.clearSession();
    resetVd04();
    lastOutline = null; lastOutlineAt = 0; alignmentHint = null;
    Object.keys(stats).forEach(k => stats[k] = k === "firstPacketMs" ? null : (Array.isArray(stats[k]) ? [] : 0));
    startedAt = Date.now();
    lastPresented = -1;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: false
    });
    if (generation !== cameraGeneration) { stream.getTracks().forEach(t => t.stop()); return; }
    liveStream = stream;
    await tuneCamera(liveStream);
    if (generation !== cameraGeneration) return;
    liveVideo.srcObject = liveStream;
    await liveVideo.play();
    if (generation !== cameraGeneration) return;
    liveRun = true;
    setStatus("Камера смотрит. Наведите её на код — можно начинать с любого места ролика.");
    schedule();
  }

  document.querySelector("#liveStart").onclick = async () => {
    cameraGeneration++;
    try { await startWebCamera(); }
    catch (e) { setStatus("Не удалось включить камеру: " + e); }
  };
  document.querySelector("#liveStop").onclick = () => {
    cameraGeneration++;
    liveRun = false;
    if (liveStream) liveStream.getTracks().forEach(t => t.stop());
    liveStream = null;
    if (window.AndroidBridge && AndroidBridge.stopNative) AndroidBridge.stopNative();
    nativeAttempted = false;
    setStatus("Камера остановлена. " + (vd04 ? progressVd04() : ""));
  };
  const nativeBtn = document.querySelector("#nativeStart");
  if (nativeBtn) nativeBtn.onclick = async () => {
    try {
      if (!window.AndroidBridge || !AndroidBridge.startNative) throw new Error("Нативный тракт доступен только в Android-приложении");
      const generation = ++cameraGeneration;
      liveRun = false;
      const hadLiveStream = !!liveStream;
      if (liveStream) liveStream.getTracks().forEach(t => t.stop());
      liveStream = null;
      VTLegacy.clearSession();
      resetVd04();
      startedAt = Date.now();
      if (hadLiveStream) {
        setStatus("Переключаю камеру.");
        await new Promise(resolve => setTimeout(resolve, 350));
        if (generation !== cameraGeneration) return;
      }
      nativeAttempted = true;
      AndroidBridge.startNative();
      setStatus("Нативная камера читает яркостную плоскость. Наведите телефон на код.");
    } catch (e) { setStatus(String(e)); }
  };

  window.VTNative = {
    onPacket(packet) {
      try {
        if (!startedAt) startedAt = Date.now();
        const header = {
          session: packet.session, k: packet.k, symbolSize: packet.symbolSize, fileSize: packet.fileSize,
          name: packet.name, hash: packet.hash, esi: packet.esi, flags: packet.flags || 0,
          payload: Uint8Array.from(atob(packet.payload), c => c.charCodeAt(0))
        };
        acceptHeader(header);
        setStatus("Поймал «" + header.name + "».\n" + progressVd04());
        maybeFinish();
      } catch (e) { setStatus("Нативный пакет не принят: " + e); }
    },
    onStatus(text) { setStatus(text); },
    onCamera(text) { cameraInfo = text; hud(true); }
  };

  file.onchange = () => { if (file.files[0]) { video.src = URL.createObjectURL(file.files[0]); video.load(); setStatus("Видео выбрано. Нажмите «Восстановить»."); } };
  document.querySelector("#stop").onclick = () => { window.__stopFile = true; };
  document.querySelector("#start").onclick = async () => {
    try {
      if (!file.files[0]) throw new Error("Сначала выберите видео");
      if (!Number.isFinite(video.duration)) await new Promise((ok, fail) => { video.onloadedmetadata = ok; video.onerror = () => fail(new Error("Не удалось открыть видео")); });
      window.__stopFile = false;
      VTLegacy.clearSession();
      resetVd04();
      startedAt = Date.now();
      for (let t = 0.08; t < video.duration && !window.__stopFile; t += 0.04) {
        await new Promise((ok, fail) => {
          const timeout = setTimeout(() => ok(), 1500);
          video.onseeked = () => { clearTimeout(timeout); ok(); };
          video.currentTime = t;
        });
        const w = video.videoWidth, h = video.videoHeight;
        const width = Math.min(1600, w), height = Math.round(width * h / w);
        canvas.width = width; canvas.height = height;
        ctx.drawImage(video, 0, 0, width, height);
        const data = ctx.getImageData(0, 0, width, height).data;
        const found = VTLocate.locateVd04(data, width, height);
        if (found.points) acceptDecoded(VTProtocol.decodeVd04Frame(data, width, height, found.points, 2));
        else {
          const side = Math.min(w, h);
          const tmp = document.createElement("canvas");
          tmp.width = 600; tmp.height = 600;
          const tctx = tmp.getContext("2d", { willReadFrequently: true });
          tctx.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 600, 600);
          const square = tctx.getImageData(0, 0, 600, 600).data;
          const legacy = VTLegacy.locate(square, 600, 600);
          if (legacy.points) VTLegacy.acceptFrame(VTLegacy.decodeVideoFrame(square, legacy.points));
        }
        setStatus("Обработано " + Math.min(100, Math.round(t / video.duration * 100)) + "%.\n" + (vd04 ? progressVd04() : VTLegacy.liveProgress()));
        if ((vd04 && vd04.decoder.complete()) || VTLegacy.ready()) break;
      }
      if (vd04 && vd04.decoder.complete()) await finishVd04();
      else if (VTLegacy.ready()) await VTLegacy.finish();
      else setStatus("Не хватает частей. Повторите показ.");
    } catch (e) { setStatus(String(e)); }
  };
})();
