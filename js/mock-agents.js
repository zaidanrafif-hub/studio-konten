// Agen "contoh" yang berjalan di browser tanpa AI. Dipakai saat mode demo atau saat kunci AI belum diisi,
// supaya seluruh alur Studio bisa dicoba. Hasilnya TEMPLATE, bukan hasil riset atau tulisan AI.
import { addDays, todayStr } from "./model.js";
import { autoScenes } from "./anim-scenes.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const topicOf = (b) => (b?.prompt || "").replace(/^(buatkan|buat)\s+(sebuah\s+)?(video|konten)\s+(tentang\s+)?/i, "").replace(/[.?!]+$/, "").trim() || "topik yang sedang ramai dibicarakan";
const WPS = 2.4;
// Potong di batas kata supaya judul tidak terpotong di tengah.
const cut = (s, n) => (s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, ""));

export async function mockAgent(agent, c) {
  await wait(350);
  const t = cut(topicOf(c.brief), 70);
  const auto = !c.brief?.prompt;

  if (agent === "research") {
    const ideas = auto
      ? [
          ["Kenapa harga barang kecil naik pelan-pelan", "ekonomi sehari-hari", 8],
          ["Kota yang hilang karena satu keputusan", "sejarah dan storytelling", 8],
          ["Asisten AI di tempat kerja: siapa yang paling terbantu", "teknologi", 7],
          ["Kebiasaan scroll malam hari dan efeknya", "fenomena sosial", 7],
          ["Bisnis kecil yang bertahan 100 tahun", "bisnis", 6],
        ]
      : [
          [`${t}: apa yang sebenarnya terjadi`, "penjelasan inti untuk orang awam", 9],
          [`3 hal tentang ${t} yang jarang dibahas`, "daftar pendek yang mudah diingat", 8],
          [`${t} dalam 10 tahun ke depan`, "proyeksi dan dampak ke kehidupan sehari-hari", 8],
          [`Kesalahan umum soal ${t}`, "meluruskan anggapan keliru", 7],
          [`Cerita di balik ${t}`, "storytelling dari satu tokoh atau kejadian", 6],
        ];
    return {
      summary: `Contoh otomatis (bukan hasil riset AI). Topik: ${t}. Isi kunci AI di Vercel agar agen mencari sumber terkini dan menilai ide dengan data nyata.`,
      angles: ["Dampak ke orang awam", "Sebelum dan sesudah", "Mitos dan fakta"],
      ideas: ideas.map(([title, angle, potential]) => ({ title, angle, why: "Mudah dijelaskan dalam satu menit dan dekat dengan keseharian penonton.", potential, risk: "Perlu verifikasi fakta sebelum tayang." })),
      sources: [],
      claims_to_verify: ["Semua angka dan klaim yang kamu tambahkan sendiri."],
    };
  }

  if (agent === "hooks") {
    const topic = c.idea?.title || t;
    const list = [
      ["pertanyaan", `Pernahkah kamu benar-benar memikirkan ini: ${topic.toLowerCase()}?`, 8, "Mengajak penonton menjawab di kepala."],
      ["fakta", `Ada satu hal soal ${t} yang hampir semua orang lewatkan.`, 7, "Menjanjikan informasi baru, harus dijawab di isi video."],
      ["storytelling", `Awalnya saya juga tidak peduli soal ${t}. Sampai kejadian ini.`, 8, "Membuka dengan cerita pribadi."],
      ["kontradiksi", `Semua orang bilang ${t} itu sederhana. Justru di situlah masalahnya.`, 7, "Bertentangan dengan keyakinan umum."],
      ["curiosity", `Jawabannya bukan yang kamu kira, dan ini yang terjadi.`, 6, "Terlalu umum, sesuaikan dengan isi."],
    ].map(([type, text, score, reason]) => ({ type, text, score, reason }));
    return { hooks: list, best: 2 };
  }

  if (agent === "script") {
    const target = Math.round((c.brief?.durationSec || 45) * WPS);
    const topic = c.idea?.title || t;
    const hook = c.hook?.text || `Ada satu hal soal ${t} yang hampir semua orang lewatkan.`;
    const body = [
      `Mari mulai dari dasarnya. ${topic} bukan sekadar kata yang sering lewat di beranda kita.`,
      `Pertama, ini memengaruhi hal-hal kecil yang kita lakukan setiap hari, sering tanpa kita sadari.`,
      `Kedua, perubahannya jarang terjadi mendadak. Biasanya pelan, lalu tiba-tiba terasa besar.`,
      `Ketiga, orang yang paham lebih awal biasanya punya lebih banyak pilihan.`,
      `Jadi yang perlu kamu lakukan bukan panik, tapi mulai memperhatikan tanda-tandanya.`,
      `Coba tanya dirimu sendiri, bagian mana yang paling terasa dalam hidupmu sekarang?`,
      `Kalau video ini membantu, simpan dan bagikan ke teman yang perlu tahu.`,
    ];
    let text = hook;
    for (const s of body) {
      if (text.split(/\s+/).length >= target) break;
      text += " " + s;
    }
    const wc = text.split(/\s+/).length;
    return {
      title: cut(topic, 80),
      script: text,
      wordCount: wc,
      estSeconds: Math.round(wc / WPS),
      claims: [{ claim: "Naskah ini template; tidak ada fakta spesifik yang diklaim.", status: "umum", note: "Tambahkan fakta dan sumber sendiri atau gunakan agen AI." }],
    };
  }

  if (agent === "storyboard") {
    const sentences = c.script.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) || [c.script];
    const queries = ["city skyline timelapse", "people walking street", "person thinking window", "typing laptop closeup", "crowd phone scrolling", "sunrise over buildings"];
    const visuals = ["Kamera pelan mendekat, suasana tenang", "Gerak kamera mengikuti subjek dari samping", "Close-up dengan fokus lembut", "Bidikan lebar yang memperlihatkan konteks"];
    // Gabungkan kalimat pendek supaya tiap adegan sekitar 4-6 detik.
    const groups = [];
    let cur = "";
    for (const s of sentences) {
      cur = cur ? cur + " " + s : s;
      if (cur.split(/\s+/).length >= 10) {
        groups.push(cur);
        cur = "";
      }
    }
    if (cur) groups.push(cur);
    return {
      scenes: groups.map((g, i) => ({
        n: i + 1,
        seconds: Math.max(3, Math.round(g.split(/\s+/).length / WPS)),
        narration: g,
        visual: visuals[i % visuals.length],
        stockQuery: queries[i % queries.length],
        onScreenText: "",
      })),
    };
  }

  if (agent === "animscenes") {
    return { scenes: autoScenes(c.script, { title: cut(topicOf(c.brief), 48) }) };
  }

  if (agent === "quick") {
    const sc = await mockAgent("script", c);
    const cap = await mockAgent("caption", c);
    return {
      title: sc.title,
      hook: c.hook?.text || sc.script.split(/(?<=[.!?])\s/)[0],
      script: sc.script,
      claims: sc.claims,
      scenes: autoScenes(sc.script, { title: cut(topicOf(c.brief), 48) }),
      caption: cap.caption,
      description: cap.description,
      hashtags: cap.hashtags,
    };
  }

  if (agent === "caption") {
    const topic = c.idea?.title || t;
    const today = todayStr();
    return {
      titleOptions: [cut(topic, 70)],
      caption: `${topic}\n\nSimpan video ini dan kirim ke teman yang perlu tahu.`,
      description: `${topic}. Dibuat dengan AI Media Studio.`,
      hashtags: ["edukasi", "faktamenarik", "fyp", "reels", "belajarbareng", "indonesia", "tips", "wawasan"],
      cta: "Simpan dan bagikan",
      bestTimes: [
        { platform: "instagram", date: addDays(today, 1), time: "19:00", reason: "Contoh: jam santai setelah pulang kerja." },
        { platform: "tiktok", date: addDays(today, 2), time: "20:00", reason: "Contoh: waktu scroll malam hari." },
        { platform: "instagram", date: addDays(today, 3), time: "12:00", reason: "Contoh: jam istirahat siang." },
      ],
      note: "Contoh otomatis. Jadwal asli sebaiknya diuji dengan data performa akunmu sendiri.",
    };
  }

  if (agent === "insight") {
    const m = c.metrics || [];
    const views = m.reduce((a, x) => a + (Number(x.views) || 0), 0);
    return {
      summary: `Contoh otomatis. Total ${views.toLocaleString("id-ID")} penayangan dari ${m.length} catatan metrik.`,
      whatWorked: ["Isi kunci AI agar analisis membandingkan hook, durasi, dan jam tayang."],
      whatToImprove: ["Catat metrik tiap platform setidaknya 48 jam setelah tayang."],
      nextIdeas: [],
      caveat: "Data yang sedikit tidak cukup untuk menyimpulkan sebab.",
    };
  }
  throw new Error("Agen tidak dikenal.");
}
