/*! NIL365 highlight engine — finds the best moments in game film and cuts them into short clips, all in the browser.
 *  How it picks moments: the crowd, bench and announcers get loud on big plays. We read the film's sound,
 *  measure how much louder each moment is than the stretch of game around it, and keep the biggest spikes.
 *  No upload of the full game is needed: only the finished clips leave the device.
 */
(function (root) {
  "use strict";

  var HOP = 0.25; // seconds per loudness frame

  // samples: Float32Array (mono), sampleRate: Hz. Returns { frames: Float32Array (dB per HOP), hop }
  function loudness(samples, sampleRate) {
    var step = Math.max(1, Math.round(sampleRate * HOP));
    var n = Math.floor(samples.length / step);
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var s = 0, o = i * step;
      for (var j = 0; j < step; j++) { var v = samples[o + j]; s += v * v; }
      out[i] = 10 * Math.log10(s / step + 1e-10);
    }
    return { frames: out, hop: HOP };
  }

  function movingAvg(a, w) {
    var out = new Float32Array(a.length), sum = 0, half = Math.floor(w / 2), cnt = 0, lo = 0, hi = -1;
    for (var i = 0; i < a.length; i++) {
      var L = Math.max(0, i - half), H = Math.min(a.length - 1, i + half);
      while (hi < H) { hi++; sum += a[hi]; cnt++; }
      while (lo < L) { sum -= a[lo]; lo++; cnt--; }
      out[i] = sum / cnt;
    }
    return out;
  }

  // Score every frame: short-term loudness (about 2s, so a sustained roar beats a single bang)
  // minus the local game baseline (about 40s). Higher = bigger reaction.
  function scoreFrames(frames, hop) {
    var shortW = Math.max(1, Math.round(2 / hop)), longW = Math.max(3, Math.round(40 / hop));
    var st = movingAvg(frames, shortW), base = movingAvg(frames, longW);
    var sc = new Float32Array(frames.length);
    for (var i = 0; i < frames.length; i++) sc[i] = st[i] - base[i];
    return sc;
  }

  // Pick up to `count` moments, each `clipLen` seconds, that do not overlap.
  // Returns [{ start, end, peak, score }] best first.
  function pickMoments(frames, hop, count, clipLen, duration) {
    if (!frames.length) return [];
    duration = duration || frames.length * hop;
    clipLen = Math.min(clipLen, duration);
    var sc = scoreFrames(frames, hop);
    var idx = [];
    for (var i = 0; i < sc.length; i++) idx.push(i);
    idx.sort(function (a, b) { return sc[b] - sc[a]; });
    // keep only real spikes: above 1.5 dB over the local baseline, or the top moments of a short, even clip
    var picks = [], gap = clipLen * 0.9;
    for (var k = 0; k < idx.length && picks.length < count; k++) {
      var f = idx[k], t = f * hop + hop / 2, s = sc[f];
      if (s < 1.5 && picks.length) break;
      if (s < 1.5 && duration > clipLen * 2) break;
      var clash = false;
      for (var p = 0; p < picks.length; p++) if (Math.abs(picks[p].peak - t) < gap) { clash = true; break; }
      if (clash) continue;
      // put the peak about two thirds in, so the clip shows the play and the reaction
      var start = Math.max(0, Math.min(duration - clipLen, t - clipLen * 0.62));
      picks.push({ start: round1(start), end: round1(start + clipLen), peak: round1(t), score: round1(s) });
    }
    return picks;
  }

  function round1(x) { return Math.round(x * 10) / 10; }

  // Browser only: decode the film's audio at a low rate (keeps memory down) and mix to mono.
  async function analyzeFile(file, onStage) {
    var Ctx = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!Ctx) throw new Error("This browser cannot read the film's sound.");
    onStage && onStage("Reading your film...");
    var buf = await file.arrayBuffer();
    onStage && onStage("Listening for the biggest plays...");
    var audio = null, rates = [8000, 16000, 22050, 44100];
    for (var r = 0; r < rates.length && !audio; r++) {
      try {
        var ctx = new Ctx(1, 1, rates[r]);
        audio = await new Promise(function (res, rej) {
          var p = ctx.decodeAudioData(buf.slice(0), res, rej);
          if (p && p.then) p.then(res, rej);
        });
      } catch (e) { audio = null; }
    }
    buf = null;
    if (!audio) throw new Error("No sound found in this film.");
    var ch = audio.numberOfChannels, len = audio.length, mono = new Float32Array(len);
    for (var c = 0; c < ch; c++) { var d = audio.getChannelData(c); for (var i = 0; i < len; i++) mono[i] += d[i] / ch; }
    var L = loudness(mono, audio.sampleRate);
    return { frames: L.frames, hop: L.hop, duration: audio.duration };
  }

  // Browser only: record one moment of a <video> into a small clip file with a thumbnail.
  // rec = makeRecorderKit(video) once (inside the tap that starts posting), then rec.cut(start, end).
  function pickMime() {
    if (!root.MediaRecorder) return null;
    var c = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    for (var i = 0; i < c.length; i++) if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c[i])) return c[i];
    return null;
  }
  function canCut() {
    var cv = root.document && document.createElement("canvas");
    return !!(pickMime() && cv && cv.captureStream && (root.AudioContext || root.webkitAudioContext));
  }

  function makeRecorderKit(video) {
    var AC = root.AudioContext || root.webkitAudioContext;
    var ac = new AC();
    var src = ac.createMediaElementSource(video);
    var dest = ac.createMediaStreamDestination();
    src.connect(dest);
    if (ac.state === "suspended") ac.resume();
    var mime = pickMime();
    var canvas = document.createElement("canvas"), g = canvas.getContext("2d");

    function seek(t) {
      return new Promise(function (res) {
        var done = false, fin = function () { if (!done) { done = true; video.removeEventListener("seeked", fin); res(); } };
        video.addEventListener("seeked", fin); video.currentTime = t; setTimeout(fin, 4000);
      });
    }

    async function cut(start, end, peak) {
      var vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
      var scale = Math.min(1, 720 / Math.min(vw, vh));
      canvas.width = Math.round(vw * scale / 2) * 2; canvas.height = Math.round(vh * scale / 2) * 2;
      await seek(start);
      g.drawImage(video, 0, 0, canvas.width, canvas.height);
      var stream = canvas.captureStream(30);
      dest.stream.getAudioTracks().forEach(function (t) { stream.addTrack(t); });
      var chunks = [], thumb = null;
      var mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2500000, audioBitsPerSecond: 128000 });
      mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      var stopped = new Promise(function (res) { mr.onstop = res; });
      var running = true, grabAt = peak != null ? peak : (start + end) / 2;
      var draw = function () {
        if (!running) return;
        g.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!thumb && video.currentTime >= grabAt) { thumb = "pending"; canvas.toBlob(function (b) { thumb = b; }, "image/jpeg", 0.82); }
        if (video.currentTime >= end || video.ended) { running = false; video.pause(); if (mr.state !== "inactive") mr.stop(); return; }
        requestAnimationFrame(draw);
      };
      mr.start(1000);
      await video.play();
      draw();
      // safety net in case frames stop arriving (tab hidden)
      var guard = setInterval(function () {
        if (!running) return clearInterval(guard);
        if (video.currentTime >= end || video.ended || video.paused) { running = false; video.pause(); if (mr.state !== "inactive") mr.stop(); clearInterval(guard); }
      }, 250);
      await stopped;
      stream.getVideoTracks().forEach(function (t) { t.stop(); });
      if (!thumb || thumb === "pending") thumb = await new Promise(function (res) { canvas.toBlob(res, "image/jpeg", 0.82); });
      var type = mime.split(";")[0];
      return { video: new Blob(chunks, { type: type }), thumb: thumb, ext: type === "video/mp4" ? "mp4" : "webm", type: type };
    }

    return { cut: cut, close: function () { try { ac.close(); } catch (e) {} } };
  }

  var api = { loudness: loudness, scoreFrames: scoreFrames, pickMoments: pickMoments, analyzeFile: analyzeFile, makeRecorderKit: makeRecorderKit, canCut: canCut, pickMime: pickMime };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.NILClip = api;
})(typeof window !== "undefined" ? window : globalThis);
