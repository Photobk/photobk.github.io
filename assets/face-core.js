/*!
 * face-core.js — ตัวช่วยกลางสำหรับ "คลังรูปภาพจังหวัดบึงกาฬ"
 * ตรวจจับใบหน้า + สร้างลายนิ้วมือใบหน้า (128 ตัวเลข) + เทียบความคล้าย
 * ทำงานในเบราว์เซอร์ทั้งหมด รูปไม่ถูกส่งออกไปไหน
 */
(function (global) {
  'use strict';

  var CDN = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15';
  var MODEL_URL = CDN + '/model';
  var INDEX_VERSION = 1;

  var loaded = false;
  var loadingPromise = null;
  var warmed = false;

  /* ---------- โหลดโมเดล ---------- */
  async function loadModels(onStep) {
    if (loaded) return;
    if (loadingPromise) return loadingPromise;

    loadingPromise = (async function () {
      if (!global.faceapi) {
        throw new Error('โหลดไลบรารีจดจำใบหน้าไม่สำเร็จ ลองเช็กอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
      }
      var steps = [
        ['ตัวตรวจจับใบหน้า', function () { return global.faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL); }],
        ['จุดสังเกตบนใบหน้า', function () { return global.faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL); }],
        ['ลายนิ้วมือใบหน้า', function () { return global.faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL); }]
      ];
      for (var i = 0; i < steps.length; i++) {
        if (onStep) onStep('กำลังเตรียมระบบ (' + (i + 1) + '/3) ' + steps[i][0], (i / steps.length));
        await steps[i][1]();
      }
      loaded = true;
      if (onStep) onStep('กำลังอุ่นเครื่องตัวตรวจจับ…', 0.95);
      await warmup();
      if (onStep) onStep('พร้อมแล้ว', 1);
    })();

    try {
      await loadingPromise;
    } finally {
      loadingPromise = null;
    }
  }

  function isReady() { return loaded; }

  /**
   * บางเครื่อง การตรวจจับ "ครั้งแรก" หลังโหลดโมเดลจะคืนผลว่างทั้งที่รูปมีใบหน้าชัด
   * (เป็นผลจากการคอมไพล์ shader รอบแรกของ WebGL) จึงยิงรอบทิ้งไว้ก่อนสองครั้ง
   */
  async function warmup() {
    if (warmed || !global.faceapi) return;
    try {
      var c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      var ctx = c.getContext('2d');
      var g = ctx.createLinearGradient(0, 0, 256, 256);
      g.addColorStop(0, '#f0d9c0');
      g.addColorStop(1, '#5a4030');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 256, 256);
      await global.faceapi.detectAllFaces(c, detectorOptions(0.3));
      await global.faceapi.detectAllFaces(c, detectorOptions(0.3));
    } catch (e) { /* ข้ามได้ ไม่กระทบการตรวจจริง */ }
    warmed = true;
  }

  /* ---------- จัดการรูป ---------- */
  function urlToImage(url, useCors) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      if (useCors) img.crossOrigin = 'anonymous';
      // Google ปฏิเสธคำขอรูปที่แนบหัวข้อ Referer มาด้วย จึงต้องไม่ส่ง Referer
      img.referrerPolicy = 'no-referrer';
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('เปิดรูปไม่ได้: ' + url)); };
      img.src = url;
    });
  }

  async function fileToCanvas(file, maxSide) {
    var url = URL.createObjectURL(file);
    try {
      var img = await urlToImage(url, false);
      return toCanvas(img, maxSide || 1600);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function toCanvas(img, maxSide) {
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    var scale = Math.min(1, (maxSide || 1600) / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));
    var c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    var ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, cw, ch);
    c.__srcWidth = w;
    c.__srcHeight = h;
    return c;
  }

  function canvasThumb(canvas, maxSide, quality) {
    var scale = Math.min(1, (maxSide || 170) / Math.max(canvas.width, canvas.height));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(canvas.width * scale));
    c.height = Math.max(1, Math.round(canvas.height * scale));
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality || 0.55);
  }

  /* ---------- ตรวจจับใบหน้า ---------- */
  function detectorOptions(minConfidence) {
    return new global.faceapi.SsdMobilenetv1Options({
      minConfidence: typeof minConfidence === 'number' ? minConfidence : 0.2,
      maxResults: 80
    });
  }

  /** คืนค่าใบหน้าทั้งหมดในรูป พร้อมกรอบแบบสัดส่วน (0-1) และลายนิ้วมือ 128 ตัวเลข */
  async function describeAll(canvas, minConfidence) {
    if (!warmed) await warmup();
    var results = await global.faceapi
      .detectAllFaces(canvas, detectorOptions(minConfidence))
      .withFaceLandmarks()
      .withFaceDescriptors();

    return results.map(function (r) {
      var b = r.detection.box;
      return {
        score: round(r.detection.score, 3),
        box: [
          clamp01(b.x / canvas.width),
          clamp01(b.y / canvas.height),
          clamp01(b.width / canvas.width),
          clamp01(b.height / canvas.height)
        ],
        pixelBox: [b.x, b.y, b.width, b.height],
        descriptor: Array.from(r.descriptor)
      };
    });
  }

  /** ใบหน้าที่ใหญ่ที่สุดในรูปเซลฟี่ (คนที่อยู่ใกล้กล้องที่สุด) */
  async function describeMainFace(canvas, minConfidence) {
    var faces = await describeAll(canvas, typeof minConfidence === 'number' ? minConfidence : 0.15);
    if (!faces.length) return null;
    faces.sort(function (a, b) {
      return (b.box[2] * b.box[3]) - (a.box[2] * a.box[3]);
    });
    return faces[0];
  }

  /* ---------- เทียบความคล้าย ---------- */
  function distance(a, b) {
    var s = 0;
    var n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) {
      var d = a[i] - b[i];
      s += d * d;
    }
    return Math.sqrt(s);
  }

  /**
   * แปลงระยะห่างเป็นเปอร์เซ็นต์ความมั่นใจแบบอ่านง่าย
   * อิงจากการวัดจริง: รูปคนเดียวกันคนละใบมักได้ราว 0.40-0.50 คนละคนมักเกิน 0.65
   */
  var PCT_CURVE = [[0.20, 99], [0.30, 96], [0.40, 90], [0.50, 72], [0.58, 55], [0.70, 25], [0.85, 2]];
  function confidencePercent(dist) {
    if (dist <= PCT_CURVE[0][0]) return 99;
    for (var i = 1; i < PCT_CURVE.length; i++) {
      if (dist <= PCT_CURVE[i][0]) {
        var a = PCT_CURVE[i - 1];
        var b = PCT_CURVE[i];
        var r = (dist - a[0]) / (b[0] - a[0]);
        return Math.max(1, Math.min(99, Math.round(a[1] + (b[1] - a[1]) * r)));
      }
    }
    return 1;
  }

  function confidenceLabel(dist) {
    if (dist <= 0.45) return { text: 'ตรงมาก', tone: 'strong' };
    if (dist <= 0.55) return { text: 'น่าจะใช่', tone: 'good' };
    if (dist <= 0.62) return { text: 'คล้าย', tone: 'maybe' };
    return { text: 'อาจจะใช่', tone: 'weak' };
  }

  /** ค้นในดัชนี: คืนรายการรูป เรียงจากคล้ายที่สุด (รูปละ 1 รายการ) */
  function searchIndex(index, descriptor, threshold) {
    var limit = typeof threshold === 'number' ? threshold : 0.55;
    var best = {};
    var faces = index.faces || [];
    for (var i = 0; i < faces.length; i++) {
      var f = faces[i];
      var d = distance(descriptor, f.d);
      if (d > limit) continue;
      var cur = best[f.p];
      if (!cur || d < cur.dist) best[f.p] = { dist: d, box: f.b };
    }

    var out = [];
    Object.keys(best).forEach(function (key) {
      var p = index.photos[key];
      if (!p) return;
      out.push({
        photo: p,
        photoIndex: Number(key),
        dist: best[key].dist,
        box: best[key].box,
        percent: confidencePercent(best[key].dist),
        label: confidenceLabel(best[key].dist)
      });
    });
    out.sort(function (a, b) { return a.dist - b.dist; });
    return out;
  }

  /* ---------- บีบอัดลายนิ้วมือใบหน้าเป็น int8 ----------
   * ลายนิ้วมือ 128 ตัวเลขถ้าเก็บเป็นข้อความจะกินราว 900 ไบต์ต่อใบหน้า
   * แปลงเป็นจำนวนเต็ม 1 ไบต์แล้วเข้ารหัส base64 เหลือราว 175 ไบต์ (เล็กลง 5 เท่า)
   * ความคลาดเคลื่อนที่เกิดขึ้นราว 0.013 เทียบกับเกณฑ์ตัดสิน 0.45-0.62 จึงไม่กระทบผลค้นหา
   */
  var Q_SCALE = 256;

  function quantizeDescriptor(desc) {
    var n = desc.length;
    var clipped = 0;
    var s = '';
    for (var i = 0; i < n; i++) {
      var v = Math.round(desc[i] * Q_SCALE);
      if (v > 127) { v = 127; clipped++; }
      else if (v < -127) { v = -127; clipped++; }
      s += String.fromCharCode(v & 0xff);
    }
    return { q: btoa(s), clipped: clipped };
  }

  function dequantizeDescriptor(b64, scale) {
    var bin = atob(b64);
    var n = bin.length;
    var sc = scale || Q_SCALE;
    var out = new Array(n);
    for (var i = 0; i < n; i++) {
      var v = bin.charCodeAt(i);
      if (v > 127) v -= 256;
      out[i] = v / sc;
    }
    return out;
  }

  /** คลายดัชนีที่เก็บแบบบีบอัดให้กลับเป็นตัวเลขพร้อมใช้ */
  function expandIndex(data) {
    var sc = data.qScale || Q_SCALE;
    var faces = data.faces || [];
    for (var i = 0; i < faces.length; i++) {
      if (!faces[i].d && faces[i].q) faces[i].d = dequantizeDescriptor(faces[i].q, sc);
    }
    return data;
  }

  /* ---------- ดัชนี ---------- */
  function photoUrl(index, photo) {
    if (!photo) return '';
    if (photo.u) return photo.u;
    var base = index.photoBase || '';
    if (base && base.slice(-1) !== '/') base += '/';
    return base + photo.f;
  }

  function photoThumb(index, photo) {
    return (photo && photo.t) ? photo.t : photoUrl(index, photo);
  }

  /**
   * โหลดดัชนีใบหน้า รองรับทั้งไฟล์เดียวและแบบแบ่งหลายไฟล์
   * อัลบั้มใหญ่จะแยกรายการใบหน้าออกเป็นไฟล์ย่อย (faceChunks) เพื่อไม่ให้ไฟล์เดียวใหญ่เกินไป
   * โดยไฟล์ย่อยอ้างอิงจากโฟลเดอร์เดียวกับไฟล์ดัชนีหลัก
   */
  async function loadIndex(url, onStep) {
    var res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error('โหลดดัชนีใบหน้าไม่ได้ (' + res.status + ')');
    var data = await res.json();
    if (!data || !Array.isArray(data.photos)) {
      throw new Error('ไฟล์ดัชนีใบหน้าไม่ถูกต้อง');
    }

    if (Array.isArray(data.faceChunks) && data.faceChunks.length) {
      var dir = url.replace(/[^/]*$/, '');
      var all = [];
      for (var i = 0; i < data.faceChunks.length; i++) {
        if (onStep) {
          onStep('กำลังโหลดข้อมูลใบหน้า (' + (i + 1) + '/' + data.faceChunks.length + ')',
                 (i + 1) / data.faceChunks.length);
        }
        var cr = await fetch(dir + data.faceChunks[i], { cache: 'no-cache' });
        if (!cr.ok) throw new Error('โหลดข้อมูลใบหน้าส่วนที่ ' + (i + 1) + ' ไม่ได้ (' + cr.status + ')');
        var part = await cr.json();
        var arr = Array.isArray(part) ? part : part.faces;
        if (!Array.isArray(arr)) throw new Error('ข้อมูลใบหน้าส่วนที่ ' + (i + 1) + ' ไม่ถูกต้อง');
        for (var k = 0; k < arr.length; k++) all.push(arr[k]);
      }
      data.faces = all;
    }

    if (!Array.isArray(data.faces)) throw new Error('ไฟล์ดัชนีใบหน้าไม่ถูกต้อง');
    await mergeUploaded(data, onStep);
    return expandIndex(data);
  }

  /**
   * ต่อรูปที่คนอัปโหลดเข้ามาทีหลังเข้ากับดัชนีหลัก
   * ไฟล์ดัชนีบนเว็บเป็นของนิ่ง ส่วนรูปใหม่อยู่ในคลังกลาง (Apps Script)
   * ถ้ายังไม่ได้เปิดคลังกลาง หรือต่อไม่ติด ก็ใช้ดัชนีเดิมไปตามปกติ
   */
  async function mergeUploaded(data, onStep) {
    var sync = global.RUNPHOTO_SYNC_URL;
    if (typeof sync !== 'string' || !/^https:\/\//.test(sync)) return;

    try {
      if (onStep) onStep('กำลังดูรูปที่อัปโหลดเพิ่ม…', 0.98);
      var u = sync + (sync.indexOf('?') < 0 ? '?' : '&') + 'what=extra&t=' + Date.now();
      var ctl = global.AbortController ? new global.AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 9000) : 0;
      var opt = { cache: 'no-cache' };
      if (ctl) opt.signal = ctl.signal;

      var res = await fetch(u, opt);
      clearTimeout(timer);
      if (!res.ok) return;

      var extra = await res.json();
      if (!extra || !Array.isArray(extra.photos) || !extra.photos.length) return;

      // ใบหน้าอ้างถึงรูปด้วยลำดับ จึงต้องเลื่อนลำดับตามจำนวนรูปเดิม
      var off = data.photos.length;
      for (var i = 0; i < extra.photos.length; i++) data.photos.push(extra.photos[i]);

      var fx = extra.faces || [];
      for (var k = 0; k < fx.length; k++) {
        data.faces.push({ p: fx[k].p + off, b: fx[k].b, q: fx[k].q });
      }

      data.totalPhotos = data.photos.length;
      data.faceCount = data.faces.length;
      data.uploadedPhotos = extra.photos.length;
    } catch (err) {
      /* ต่อคลังกลางไม่ได้ ใช้ดัชนีเดิมเท่าที่มี */
    }
  }

  /* ---------- helper ---------- */
  function round(v, digits) {
    var m = Math.pow(10, digits);
    return Math.round(v * m) / m;
  }
  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  function roundDescriptor(desc) {
    var out = new Array(desc.length);
    for (var i = 0; i < desc.length; i++) out[i] = Math.round(desc[i] * 10000) / 10000;
    return out;
  }
  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  global.FaceCore = {
    CDN: CDN,
    MODEL_URL: MODEL_URL,
    INDEX_VERSION: INDEX_VERSION,
    loadModels: loadModels,
    isReady: isReady,
    urlToImage: urlToImage,
    fileToCanvas: fileToCanvas,
    toCanvas: toCanvas,
    canvasThumb: canvasThumb,
    describeAll: describeAll,
    describeMainFace: describeMainFace,
    distance: distance,
    confidencePercent: confidencePercent,
    confidenceLabel: confidenceLabel,
    searchIndex: searchIndex,
    loadIndex: loadIndex,
    expandIndex: expandIndex,
    quantizeDescriptor: quantizeDescriptor,
    dequantizeDescriptor: dequantizeDescriptor,
    photoUrl: photoUrl,
    photoThumb: photoThumb,
    roundDescriptor: roundDescriptor,
    formatBytes: formatBytes,
    round: round
  };
})(window);
