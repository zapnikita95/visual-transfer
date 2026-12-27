(function (root) {
  function components(mask, w, h) {
    const seen = new Uint8Array(w * h);
    const q = new Int32Array(w * h);
    const found = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const start = y * w + x;
        if (!mask[start] || seen[start]) continue;
        let head = 0, tail = 0;
        q[tail++] = start; seen[start] = 1;
        let minx = x, maxx = x, miny = y, maxy = y, n = 0;
        while (head < tail) {
          const a = q[head++], xx = a % w, yy = (a / w) | 0;
          n++;
          if (xx < minx) minx = xx; if (xx > maxx) maxx = xx;
          if (yy < miny) miny = yy; if (yy > maxy) maxy = yy;
          if (xx && mask[a-1] && !seen[a-1]) { seen[a-1]=1; q[tail++]=a-1; }
          if (xx+1<w && mask[a+1] && !seen[a+1]) { seen[a+1]=1; q[tail++]=a+1; }
          if (yy && mask[a-w] && !seen[a-w]) { seen[a-w]=1; q[tail++]=a-w; }
          if (yy+1<h && mask[a+w] && !seen[a+w]) { seen[a+w]=1; q[tail++]=a+w; }
        }
        const bw = maxx - minx + 1, bh = maxy - miny + 1;
        if (bw < 5 || bh < 5 || n < 12) continue;
        found.push({ x: (minx + maxx + 1) / 2, y: (miny + maxy + 1) / 2, n, bw, bh, minx, maxx, miny, maxy });
      }
    }
    found.sort((a, b) => b.n - a.n);
    return found;
  }

  function darkness(rgba, w, h, x, y) {
    const ix = Math.max(0, Math.min(w - 1, Math.round(x)));
    const iy = Math.max(0, Math.min(h - 1, Math.round(y)));
    const j = (iy * w + ix) * 4;
    return (rgba[j] + rgba[j + 1] + rgba[j + 2]) / 3;
  }

  function classifyMarker(rgba, w, h, c) {
    const span = Math.min(c.bw, c.bh);
    const mid = Math.max(3, span * 0.24);
    const rim = Math.max(4, span * 0.42);
    const center = darkness(rgba, w, h, c.x, c.y);
    const ring = (
      darkness(rgba, w, h, c.x + mid, c.y) +
      darkness(rgba, w, h, c.x - mid, c.y) +
      darkness(rgba, w, h, c.x, c.y + mid) +
      darkness(rgba, w, h, c.x, c.y - mid)
    ) / 4;
    const outer = (
      darkness(rgba, w, h, c.x + rim, c.y) +
      darkness(rgba, w, h, c.x - rim, c.y) +
      darkness(rgba, w, h, c.x, c.y + rim) +
      darkness(rgba, w, h, c.x, c.y - rim)
    ) / 4;
    if (center < 90 && ring > 140 && outer < 120) return "tl";
    if (center > 140 && ring < 110) return "br";
    return "solid";
  }

  function quietAround(rgba, w, h, c) {
    const pad = Math.max(4, Math.round(Math.min(c.bw, c.bh) * 0.35));
    let dark = 0, count = 0;
    for (let y = Math.max(0, c.miny - pad); y <= Math.min(h - 1, c.maxy + pad); y++) {
      for (let x = Math.max(0, c.minx - pad); x <= Math.min(w - 1, c.maxx + pad); x++) {
        if (x >= c.minx && x <= c.maxx && y >= c.miny && y <= c.maxy) continue;
        count++;
        if (darkness(rgba, w, h, x, y) < 90) dark++;
      }
    }
    return count ? dark / count : 1;
  }

  // Refine the bounding box using the mass of the outer square. Interior
  // holes are symmetric. Ignore nearby data cells outside the marker.
  function refine(rgba, w, h, c) {
    let sx = 0, sy = 0, weight = 0;
    for (let y = Math.max(0,c.miny-1); y <= Math.min(h-1,c.maxy+1); y++) {
      for (let x = Math.max(0,c.minx-1); x <= Math.min(w-1,c.maxx+1); x++) {
        const v = Math.max(0, 215 - rgba[(y*w+x)*4+1]);
        sx += v*(x+.5); sy += v*(y+.5); weight += v;
      }
    }
    if (weight && Math.hypot(sx/weight-c.x,sy/weight-c.y) < 1.4) {
      c.x=sx/weight; c.y=sy/weight;
    }
    return {x:c.x,y:c.y};
  }

  function follow(rgba,w,h,previous) {
    const length = Math.hypot(previous[1].x-previous[0].x,previous[1].y-previous[0].y);
    const points = [];
    for (let i=0;i<4;i++) {
      const p=previous[i], expected=length*[45,37,37,33][i]/1336;
      const r=Math.ceil(Math.max(36,expected*2.1));
      const left=Math.max(0,Math.floor(p.x-r)), top=Math.max(0,Math.floor(p.y-r));
      const rw=Math.min(w-left,2*r), rh=Math.min(h-top,2*r);
      if (rw < expected || rh < expected) return null;
      const mask=new Uint8Array(rw*rh);
      for(let y=0;y<rh;y++) {
        let k=((top+y)*w+left)*4+1;
        for(let x=0;x<rw;x++, k+=4) mask[y*rw+x]=rgba[k]<108 ? 1:0;
      }
      let best=null, cost=Infinity;
      for(const c of components(mask,rw,rh)) {
        if(c.minx<=0 || c.miny<=0 || c.maxx>=rw-1 || c.maxy>=rh-1 ||
           c.bw<expected*.6 || c.bh<expected*.6 || c.bw>expected*1.65 || c.bh>expected*1.65 ||
           c.n<c.bw*c.bh*.3) continue;
        c.x+=left; c.minx+=left; c.maxx+=left; c.y+=top; c.miny+=top; c.maxy+=top;
        if(quietAround(rgba,w,h,c)>.14) continue;
        const score=Math.hypot(c.x-p.x,c.y-p.y)+Math.abs(c.bw-expected)+Math.abs(c.bh-expected);
        if(score<cost) {cost=score;best=c;}
      }
      if(!best) return null;
      points.push(refine(rgba,w,h,best));
    }
    return points;
  }

  function locateVd04(rgba, w, h, previous) {
    if (previous && previous.length===4) {
      const points=follow(rgba,w,h,previous);
      if(points) return {points,candidates:[],tracked:true};
    }
    const mask = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < w * h; i++, p += 4) mask[i] = (rgba[p] < 80 && rgba[p + 1] < 80 && rgba[p + 2] < 80) ? 1 : 0;
    const minSide = Math.max(10, Math.round(Math.min(w, h) * 0.018));
    const maxSide = Math.max(48, Math.round(Math.min(w, h) * 0.12));
    const cand = components(mask, w, h).filter(c =>
      c.bw >= minSide && c.bh >= minSide && c.bw <= maxSide && c.bh <= maxSide &&
      c.bw / c.bh > 0.55 && c.bw / c.bh < 1.8 &&
      quietAround(rgba, w, h, c) < 0.12
    );
    if (cand.length < 3) return { points: null, candidates: cand };
    let tl = null;
    for (const c of cand) {
      const kind = classifyMarker(rgba, w, h, c);
      refine(rgba,w,h,c);
      c.kind = kind;
      if (kind === "tl" && (!tl || c.n > tl.n)) tl = c;
    }
    if (!tl) return { points: null, candidates: cand };
    const rest = cand.filter(c => c !== tl);
    if (rest.length < 2) return { points: null, candidates: cand };
    // A small feature inside the data area can resemble the hollow marker.
    // Rank all real candidate quadrilaterals instead of trusting that label.
    const pool = rest.slice(0, 30);
    let best = null, bestScore = 1e18;
    for (let i = 0; i < pool.length; i++) {
      for (let j = 0; j < pool.length; j++) {
        if (i === j) continue;
        const tr = pool[i], bl = pool[j];
        const ax = tr.x - tl.x, ay = tr.y - tl.y;
        const bx = bl.x - tl.x, by = bl.y - tl.y;
        const width = Math.hypot(ax, ay), height = Math.hypot(bx, by);
        if (width < 40 || height < 24 || width / height < 1.15 || width / height > 2.6) continue;
        const sine = Math.abs(ax * by - ay * bx) / (width * height);
        if (sine < 0.45) continue;
        for (let k = 0; k < pool.length; k++) {
          if (k === i || k === j) continue;
          const corner = pool[k];
          const residual = Math.hypot(corner.x - (tr.x + bl.x - tl.x), corner.y - (tr.y + bl.y - tl.y)) / Math.max(width, height);
          if (residual > 0.8) continue;
          const score = 0.5 * Math.abs(width / height - 1.78) + 3 * residual + 0.3 * (1 - sine) - (corner.kind === 'br' ? 0.05 : 0);
          if (score < bestScore) { bestScore = score; best = orderCorners(tl, tr, corner, bl); }
        }
      }
    }
    return best ? { points: best, candidates: cand } : { points: null, candidates: cand };
  }

  function orderCorners(tl, tr, br, bl) {
    const pts = [tl, tr, br, bl];
    const width = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const height = Math.hypot(bl.x - tl.x, bl.y - tl.y);
    if (width < 40 || height < 24) return null;
    const aspect = width / height;
    if (aspect < 1.15 || aspect > 2.6) return null;
    return pts.map(p => ({ x: p.x, y: p.y }));
  }

  function locateSquare(d, w, h) {
    const mask = new Uint8Array(w * h), seen = new Uint8Array(w * h), candidates = [];
    for (let i = 0; i < w * h; i++) { const p = i * 4; mask[i] = (d[p] < 65 && d[p + 1] < 65 && d[p + 2] < 65) ? 1 : 0; }
    const q = new Int32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const start = y * w + x; if (!mask[start] || seen[start]) continue;
      let head = 0, tail = 0; q[tail++] = start; seen[start] = 1;
      let minx = x, maxx = x, miny = y, maxy = y, n = 0;
      while (head < tail) {
        const a = q[head++], xx = a % w, yy = (a / w) | 0; n++;
        if (xx < minx) minx = xx; if (xx > maxx) maxx = xx; if (yy < miny) miny = yy; if (yy > maxy) maxy = yy;
        for (const z of [a - 1, a + 1, a - w, a + w]) if (z >= 0 && z < w * h && !seen[z] && mask[z] && Math.abs(z % w - xx) + Math.abs(((z / w) | 0) - yy) === 1) { seen[z] = 1; q[tail++] = z; }
      }
      const bw = maxx - minx + 1, bh = maxy - miny + 1;
      if (bw < 5 || bh < 5 || bw > 35 || bh > 35 || bw / bh < .6 || bw / bh > 1.65 || n / (bw * bh) < .55) continue;
      let pad = 3, black = 0, count = 0;
      for (let yy = Math.max(0, miny - pad); yy <= Math.min(h - 1, maxy + pad); yy++) for (let xx = Math.max(0, minx - pad); xx <= Math.min(w - 1, maxx + pad); xx++) {
        if (xx >= minx && xx <= maxx && yy >= miny && yy <= maxy) continue; count++; black += mask[yy * w + xx];
      }
      if (black / count > .06) continue;
      candidates.push({ x: (minx + maxx + 1) / 2, y: (miny + maxy + 1) / 2, n });
    }
    candidates.sort((a, b) => b.n - a.n);
    const top = candidates.slice(0, 30);
    let best = null, bscore = 1e9;
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) for (let k = j + 1; k < top.length; k++) for (let l = k + 1; l < top.length; l++) {
      const a = [top[i], top[j], top[k], top[l]], cx = a.reduce((s, p) => s + p.x, 0) / 4, cy = a.reduce((s, p) => s + p.y, 0) / 4;
      a.sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx));
      const sides = a.map((p, idx) => dist(p, a[(idx + 1) % 4])), min = Math.min(...sides), max = Math.max(...sides);
      if (min < 190 || max / min > 1.6) continue;
      const d1 = dist(a[0], a[2]), d2 = dist(a[1], a[3]);
      if (Math.abs(d1 - d2) / Math.max(d1, d2) > .25) continue;
      const diag = Math.hypot(a[0].x + a[2].x - a[1].x - a[3].x, a[0].y + a[2].y - a[1].y - a[3].y);
      const score = (max / min - 1) + Math.abs(d1 - d2) / max + diag / max + 0.35 * (1 - Math.min(max / 600, 1));
      if (score < bscore) { bscore = score; best = a; }
    }
    if (!best) return { points: null, count: candidates.length, candidates: top };
    const k = best.reduce((m, p, i) => p.x + p.y < best[m].x + best[m].y ? i : m, 0);
    best = best.slice(k).concat(best.slice(0, k));
    return { points: best, count: candidates.length, score: bscore, candidates: top };
  }

  root.VTLocate = { locateVd04, locateSquare, classifyMarker };
})(typeof globalThis !== "undefined" ? globalThis : this);
