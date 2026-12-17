// Menguji teks siap-salin untuk blok "Siapkan posting".
import test from "node:test";
import assert from "node:assert/strict";
import { prepCopy } from "../js/publishing.js";

test("prepCopy menggabungkan caption dan hashtag dengan satu baris kosong", () => {
  const t = prepCopy({ caption: "  Harga naik terus.  ", hashtags: ["#ekonomi", "tips"] });
  assert.equal(t, "Harga naik terus.\n\n#ekonomi #tips");
});

test("prepCopy kosong bila caption belum dibuat", () => {
  assert.equal(prepCopy(null), "");
  assert.equal(prepCopy(undefined), "");
});

test("prepCopy tetap jalan tanpa hashtag", () => {
  assert.equal(prepCopy({ caption: "Halo" }), "Halo");
});
