// Robot settings that can be changed from the dashboard (robot-ai STATUS.md, "Pengaturan dari dashboard", app v0.17.0).
// Shared by the browser (<script src="/robotsettings.js">, builds the form) and the server (import, validates), so the ranges
// in the form and the ones enforced on save can never differ. API keys, PINs, tokens, camera and mic channel are not here on purpose.
globalThis.RobotSettings = (() => {
  const MIC = {
    min_level: { min: 50, max: 8000, label: 'Ambang suara minimum', hint: 'Suara lebih pelan dari ini diabaikan.' },
    noise_factor: { min: 1, max: 10, label: 'Kepekaan terhadap bising', hint: 'Kelipatan dari derau ruangan.' },
    min_speech_ms: { min: 30, max: 1000, label: 'Ucapan terpendek (ms)' },
    end_silence_ms: { min: 200, max: 5000, label: 'Jeda tanda selesai bicara (ms)' },
    no_speech_ms: { min: 1000, max: 30000, label: 'Batas menunggu ucapan (ms)', talkOnly: true },
    max_utterance_ms: { min: 2000, max: 60000, label: 'Ucapan terpanjang (ms)' },
  };
  const KEYS = {
    persona: { type: 'text', max: 20000, group: 'ai', rows: 10, label: 'Persona dan info tempat untuk AI' },
    quick_questions: { type: 'text', max: 5000, group: 'ai', rows: 4, label: 'Pertanyaan cepat (tombol ⌨)', hint: 'Satu pertanyaan per baris.' },
    greet_visitors: { type: 'bool', group: 'ai', label: 'Sapa pengunjung yang berhenti di depan robot' },
    stt_engine: { type: 'enum', group: 'listen', label: 'Mesin pendengaran',
      values: { auto: 'Otomatis', robot: 'Bawaan robot', whisper: 'Whisper (di perangkat)', elevenlabs: 'ElevenLabs', azure: 'Azure', android: 'Android' } },
    stt_auto_language: { type: 'bool', group: 'listen', label: 'Kenali bahasa pengunjung otomatis' },
    stt_keyterms: { type: 'text', max: 2000, group: 'listen', rows: 2, label: 'Kata yang diutamakan', hint: 'Dipisah koma. Dipakai ElevenLabs, menambah sekitar 20% biaya pengenalan suara.' },
    listen_for_name: { type: 'bool', group: 'listen', label: 'Dengarkan panggilan "Timo" saat diam', hint: 'Setiap ucapan di sekitar robot dikirim ke pengenal suara.' },
    mic_idle: { type: 'mic', group: 'mic', label: 'Saat diam' },
    mic_talk: { type: 'mic', group: 'mic', label: 'Saat berbicara' },
    face_match_threshold: { type: 'num', min: 0.3, max: 0.8, group: 'face', label: 'Ambang mengenali orang', hint: 'Lebih tinggi = lebih ketat, lebih jarang salah orang.' },
    head_tilt_gain: { type: 'num', min: 0, max: 150, group: 'face', label: 'Gerak kepala atas-bawah', hint: '0 = mati.' },
    face_follow_mirror: { type: 'bool', group: 'face', label: 'Balik arah kiri-kanan kepala' },
    face_max_m: { type: 'num', min: 0.5, max: 10, group: 'face', label: 'Jarak terjauh wajah diikuti dan disapa (meter)',
      hint: 'Orang lebih jauh diabaikan: kepala tidak menoleh, robot tidak menyapa. Diperkirakan dari besar wajah di kamera. Aplikasi robot 0.26.0 ke atas.' },
    face_style: { type: 'enum', group: 'face', label: 'Wajah di layar', values: { sticker: 'Stiker', cartoon: 'Kartun', kawaii: 'Kawaii' } },
    light_mode: { type: 'bool', group: 'face', label: 'Latar putih' },
    dock_below: { type: 'num', min: 10, max: 60, group: 'battery', label: 'Pulang ke dock saat baterai ≤ (%)', hint: 'Juga menghentikan patroli.' },
    leave_dock_at: { type: 'num', min: 0, max: 100, group: 'battery', label: 'Kembali bertugas saat baterai ≥ (%)',
      hint: 'Setelah pulang sendiri karena baterai lemah. 0 = mati. Robot menaikkannya minimal ke ambang pulang + 10.' },
    arrival_wait_sec: { type: 'num', min: 0, max: 600, group: 'nav', label: 'Lama menunggu di tujuan (detik)', hint: 'Sebelum kembali ke titik tunggu.' },
    music_on_patrol: { type: 'bool', group: 'music', label: 'Putar lagu saat patroli', hint: 'Jingle Bells, berulang.' },
    music_when_idle: { type: 'bool', group: 'music', label: 'Putar lagu saat diam menunggu' },
    music_volume: { type: 'num', min: 0, max: 100, group: 'music', label: 'Volume lagu (%)' },
    christmas_on_patrol: { type: 'bool', group: 'music', label: 'Hiasan Natal dan salju saat patroli' },
    christmas_always: { type: 'bool', group: 'music', label: 'Mode Natal: hiasan dan salju selalu tampil', hint: 'Juga saat tidak patroli. Hilang sebentar saat robot bercakap.' },
    debug_mode: { type: 'bool', group: 'other', label: 'Mode debug: log di layar utama' },
  };
  const GROUPS = { ai: 'AI', listen: 'Mendengar', mic: 'Ambang suara', face: 'Wajah dan kepala', battery: 'Baterai', nav: 'Navigasi', music: 'Musik dan hiasan', other: 'Lainnya' };
  const inRange = (v, d) => typeof v === 'number' && Number.isFinite(v) && v >= d.min && v <= d.max;

  /** Throws Error(message in Indonesian) on the first bad key; returns a clean copy (only known keys). */
  function validate(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('settings harus objek');
    const out = {};
    for (const [k, v] of Object.entries(s)) {
      const d = KEYS[k];
      if (!d) throw new Error(`Pengaturan “${k}” tidak dikenal`);
      const bad = () => { throw new Error(`${d.label}: nilai tidak valid`); };
      if (d.type === 'text') { if (typeof v !== 'string') bad(); if (v.length > d.max) throw new Error(`${d.label}: paling panjang ${d.max.toLocaleString('id-ID')} karakter`); }
      else if (d.type === 'bool') { if (typeof v !== 'boolean') bad(); }
      else if (d.type === 'enum') { if (!Object.hasOwn(d.values, v)) bad(); }
      else if (d.type === 'num') { if (!inRange(v, d)) throw new Error(`${d.label}: harus ${d.min}–${d.max}`); }
      else { // mic
        if (!v || typeof v !== 'object' || Array.isArray(v)) bad();
        for (const [mk, mv] of Object.entries(v)) {
          const md = MIC[mk];
          if (!md) throw new Error(`Ambang suara “${mk}” tidak dikenal`);
          if (!inRange(mv, md)) throw new Error(`Ambang suara ${d.label.toLowerCase()}, ${md.label.toLowerCase()}: harus ${md.min}–${md.max}`);
        }
      }
      out[k] = v;
    }
    return out;
  }

  /** What the robot reports, kept to the known keys (anything else, e.g. a key sent by mistake, is never stored). */
  const pick = (s) => Object.fromEntries(Object.entries(s && typeof s === 'object' && !Array.isArray(s) ? s : {}).filter(([k]) => Object.hasOwn(KEYS, k)));

  return { KEYS, MIC, GROUPS, validate, pick };
})();
