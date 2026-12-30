/*
  AlbumStore — ตัวโหลดรายชื่ออัลบั้มที่ใช้ร่วมกันทุกหน้า
  ลำดับการหา
    1) คลังอัลบั้มกลาง (Google Apps Script) ถ้าตั้งค่าไว้ใน assets/sync-config.js
       ทุกเครื่องเห็นตรงกันทันที ติ๊กในมือถือแล้วคอมรีเฟรชก็เห็นเลย
    2) data/albums.json ที่อยู่บนเว็บ (ทุกคนเห็นเหมือนกัน แต่ต้องอัปไฟล์เอง)
    3) ฉบับร่างใน localStorage ของหน้าแบ่งอัลบั้ม (เห็นเฉพาะเครื่องที่ติ๊กไว้)
  คืนค่า { albums, source, indexFile, updatedAt } โดย source เป็น 'cloud' | 'file' | 'draft' | 'none'
*/
(function (global) {
  var LS_KEY = 'runphoto.albums.v1';

  var COLORS = ['#E53935', '#1E88E5', '#43A047', '#8E24AA', '#FB8C00', '#00897B',
    '#D81B60', '#3949AB', '#7CB342', '#F4511E', '#00ACC1', '#5E35B1'];

  /** ชื่อไฟล์ที่ผู้ดูแลสั่งลบ ทุกหน้าต้องไม่เอามาโชว์และไม่เอามานับ */
  function hiddenOf(data) {
    var list = (data && data.hidden) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] === 'string' && list[i]) out.push(list[i]);
    }
    return out;
  }

  function clean(data) {
    var list = (data && data.albums) || [];
    var gone = {};
    hiddenOf(data).forEach(function (f) { gone[f] = true; });
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a || !a.slug || !a.photos || !a.photos.length) continue;
      a.photos = a.photos.filter(function (f) { return !gone[f]; });
      if (!a.photos.length) continue;
      a.color = a.color || COLORS[out.length % COLORS.length];
      if (!a.covers || !a.covers.length) a.covers = a.cover ? [a.cover] : [];
      out.push(a);
    }
    return out;
  }

  /** ที่อยู่คลังกลาง รับเฉพาะ https เพื่อไม่ให้พลาดไปยิงที่อื่น */
  function syncUrl() {
    var u = global.RUNPHOTO_SYNC_URL;
    return (typeof u === 'string' && /^https:\/\//.test(u)) ? u : '';
  }

  /** ดึง JSON พร้อมกันเวลาค้าง ถ้าคลังกลางล่มจะได้ตกไปใช้ไฟล์สำรองเร็ว ๆ */
  function fetchJson(url, ms) {
    var ctl = global.AbortController ? new global.AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms || 9000) : 0;
    var opt = { cache: 'no-cache' };
    if (ctl) opt.signal = ctl.signal;
    return fetch(url, opt).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function pack(data, source) {
    var albums = clean(data);
    if (!albums.length) throw new Error('empty');
    return {
      albums: albums,
      hidden: hiddenOf(data),
      source: source,
      indexFile: (data && data.indexFile) || '',
      updatedAt: (data && data.updatedAt) || ''
    };
  }

  /** ตัดรูปที่ถูกลบออกจากอัลบั้มชุดหนึ่ง ใช้ตอนเอาไฟล์เก่ามารวมกับคลังกลาง */
  function dropHidden(albums, hidden) {
    if (!hidden || !hidden.length) return albums;
    var gone = {};
    hidden.forEach(function (f) { gone[f] = true; });
    var out = [];
    for (var i = 0; i < albums.length; i++) {
      var a = albums[i];
      a.photos = (a.photos || []).filter(function (f) { return !gone[f]; });
      if (a.photos.length) out.push(a);
    }
    return out;
  }

  function fromDraft() {
    var raw = null;
    try { raw = JSON.parse(global.localStorage.getItem(LS_KEY)); } catch (e) { raw = null; }
    try {
      return pack(raw, 'draft');
    } catch (e) {
      return { albums: [], hidden: [], source: 'none', indexFile: '', updatedAt: '' };
    }
  }

  /**
   * รวมอัลบั้มสองชุดเข้าด้วยกัน
   * ยึดลำดับของ base ไว้ก่อน ถ้า slug ซ้ำให้ชุด top ทับ แล้วต่อท้ายด้วยอัลบั้มที่มีเฉพาะใน top
   */
  function merge(base, top) {
    var out = [], at = {}, i, s;
    for (i = 0; i < base.length; i++) {
      s = base[i].slug;
      at[s] = out.length;
      out.push(base[i]);
    }
    for (i = 0; i < top.length; i++) {
      s = top[i].slug;
      if (Object.prototype.hasOwnProperty.call(at, s)) out[at[s]] = top[i];
      else { at[s] = out.length; out.push(top[i]); }
    }
    return out;
  }

  function fromFile() {
    return fetchJson('data/albums.json', 8000).then(function (d) { return pack(d, 'file'); });
  }

  function load() {
    var url = syncUrl();
    if (!url) return fromFile().catch(fromDraft);

    return fetchJson(url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), 9000)
      .then(function (cloud) {
        var got = pack(cloud, 'cloud');
        if (cloud && cloud.complete) return got;
        // คลังกลางยังมีแต่อัลบั้มที่เพิ่งอัปเข้ามา ยังไม่ใช่ทั้งคลัง
        // เอาไฟล์บนเว็บมารวมด้วย อัลบั้มเดิมจะได้ไม่หายไปจากหน้าแรก
        return fromFile().then(function (f) {
          got.albums = merge(dropHidden(f.albums, got.hidden), got.albums);
          got.indexFile = got.indexFile || f.indexFile;
          return got;
        }, function () { return got; });
      })
      .catch(fromFile)
      .catch(fromDraft);
  }

  global.AlbumStore = { load: load, colors: COLORS, key: LS_KEY, syncUrl: syncUrl };
})(window);
