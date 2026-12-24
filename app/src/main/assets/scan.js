(function () {
  const status = document.querySelector("#status");
  const canvas = document.querySelector("#view");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const liveVideo = document.querySelector("#liveVideo");
  const bar = document.querySelector("#bar");
  const diagBox = document.querySelector("#diagnostics");
  const file = document.querySelector("#file");
  const video = document.querySelector("#vid");

  let liveStream = null, liveRun = false, liveBusy = false, lastPresented = -1, startedAt = 0;
  let vd04 = null;
  const stats = { frames: 0, located: 0, accepted: 0, duplicates: 0, firstPacketMs: null };

  function setStatus(text) { status.textContent = text; }
  function setBar(pct) { bar.style.width = Math.max(0, Math.min(100, pct)) + "%"; }
  function humanBytes(n) {
    if (n < 1024) return n + " байт";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " КБ";
    return (n / (1024 * 1024)).toFixed(2) + " МБ";
  }
  function progressVd04() {
    if (!vd04) return "Ищу код на экране.";
    const pct = Math.floor(100 * vd04.decoder.have / vd04.k);
    setBar(pct);
    const elapsed = (Date.now() - startedAt) / 1000;
    const got = vd04.decoder.have * vd04.symbolSize;
    const speed = elapsed > 0.4 ? Math.round(got * 8 / elapsed) : 0;
    return vd04.name + " · " + humanBytes(vd04.fileSize) + "\nСобрано " + vd04.decoder.have + " из " + vd04.k + " частей · " + pct + "%\nПолезная скорость сейчас около " + speed + " бит/с.";
  }

  function resetVd04() { vd04 = null; setBar(0); }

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

  function drawFrame() {
    const w = liveVideo.videoWidth, h = liveVideo.videoHeight;
    if (!w || !h) return null;
    const width = Math.min(960, w);
    const height = Math.round(width * h / w);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    ctx.drawImage(liveVideo, 0, 0, width, height);
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  }

  function acceptVd04(header) {
    if (!vd04) {
      vd04 = {
        session: header.session, k: header.k, symbolSize: header.symbolSize, fileSize: header.fileSize,
        name: header.name, hash: header.hash,
        decoder: new VTProtocol.FountainDecoder(header.k, header.symbolSize, header.fileSize)
      };
      stats.firstPacketMs = Date.now() - startedAt;
    } else if (vd04.session !== header.session || vd04.hash !== header.hash) {
      return false;
    }
    const before = vd04.decoder.have;
    vd04.decoder.add(header.esi, header.payload, header.session);
    if (vd04.decoder.have === before) stats.duplicates++;
    else stats.accepted++;
    return true;
  }

  async function processFrame(frameId) {
    const frame = drawFrame();
    if (!frame) return;
    stats.frames++;
    const colors = 2;
    const found = VTLocate.locateVd04(frame.data, frame.width, frame.height);
    if (found.points) {
      stats.located++;
      const decoded = VTProtocol.decodeVd04Frame(frame.data, frame.width, frame.height, found.points, colors);
      if (decoded && decoded.ok) {
        acceptVd04(decoded.header);
        setStatus("Поймал «" + decoded.header.name + "».\n" + progressVd04());
        ctx.strokeStyle = "#7dcea0"; ctx.lineWidth = 3; ctx.beginPath();
        found.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        ctx.closePath(); ctx.stroke();
        if (vd04 && vd04.decoder.complete()) {
          liveRun = false;
          if (liveStream) liveStream.getTracks().forEach(t => t.stop());
          liveStream = null;
          await finishVd04();
        }
        return;
      }
    }
    const side = Math.min(frame.width, frame.height);
    const sx = (frame.width - side) / 2, sy = (frame.height - side) / 2;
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
      return;
    }
    setStatus(vd04 ? progressVd04() : "Ищу угловые метки. Поместите код в кадр целиком, без спешки.");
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
          finally {
            liveBusy = false;
            diagBox.textContent = "Кадры: " + stats.frames + "; найдено: " + stats.located + "; принято: " + stats.accepted + "; повторы: " + stats.duplicates + (stats.firstPacketMs != null ? "; первый пакет: " + stats.firstPacketMs + " мс" : "");
          }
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

  document.querySelector("#liveStart").onclick = async () => {
    try {
      if (liveStream) liveStream.getTracks().forEach(t => t.stop());
      VTLegacy.clearSession();
      resetVd04();
      Object.keys(stats).forEach(k => stats[k] = k === "firstPacketMs" ? null : 0);
      startedAt = Date.now();
      lastPresented = -1;
      liveStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      liveVideo.srcObject = liveStream;
      await liveVideo.play();
      liveRun = true;
      setStatus("Камера смотрит. Наведите её на код — можно начинать с любого места ролика.");
      schedule();
    } catch (e) {
      setStatus("Не удалось включить камеру: " + e);
    }
  };
  document.querySelector("#liveStop").onclick = () => {
    liveRun = false;
    if (liveStream) liveStream.getTracks().forEach(t => t.stop());
    liveStream = null;
    setStatus("Камера остановлена. " + (vd04 ? progressVd04() : ""));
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
        liveVideo.videoWidth = video.videoWidth;
        const w = video.videoWidth, h = video.videoHeight;
        const width = Math.min(960, w), height = Math.round(width * h / w);
        canvas.width = width; canvas.height = height;
        ctx.drawImage(video, 0, 0, width, height);
        const data = ctx.getImageData(0, 0, width, height).data;
        const found = VTLocate.locateVd04(data, width, height);
        if (found.points) {
          const decoded = VTProtocol.decodeVd04Frame(data, width, height, found.points, 2);
          if (decoded && decoded.ok) acceptVd04(decoded.header);
        } else {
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
