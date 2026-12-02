"use strict";
// Platform tiruan untuk uji dan demo. Meniru sifat penting platform sungguhan:
//  * upload -> menunggu diproses -> publish, dengan ID di tiap tahap;
//  * satu container/unggahan hanya bisa dipublikasikan SEKALI (publish kedua ditolak);
//  * respons publish bisa hilang walau platform sudah menerima (timeout) -> adapter wajib rekonsiliasi.

const { PublishError } = require("../errors.cjs");

class MockPlatform {
  constructor(opts = {}) {
    this.opts = {
      failUpload: 0,               // berapa kali upload gagal sementara
      failPublishAfterAccept: 0,   // berapa kali publish "timeout" padahal platform sudah membuat postingan
      processingPolls: 0,          // berapa kali platform bilang "masih diproses"
      rejectPermanent: false,      // platform menolak video secara permanen
      authExpiredOnce: false,      // panggilan pertama ditolak 401 sampai token diperbarui
      refreshFails: false,         // pembaruan token gagal
      visibility: null,            // paksa visibilitas hasil
      ...opts,
    };
    // Awalan acak per instans: tabel published_posts unik per (platform, external_id), dan worker yang
    // dijalankan ulang tidak boleh menghasilkan ID yang sama dengan proses sebelumnya.
    this.instanceId = Math.random().toString(36).slice(2, 8);
    this.uploads = new Map();
    this.posts = [];
    this.calls = [];
    this.duplicatePublishAttempts = 0;
    this.tokenRefreshed = false;
    this.clock = opts.now || (() => new Date());
  }

  adapter(platform) {
    const p = this;
    return {
      platform,
      mock: true,

      async refresh() {
        p.calls.push("refresh");
        if (p.opts.refreshFails) throw new Error("refresh_token ditolak platform");
        p.tokenRefreshed = true;
        return { tokens: null, expiresAt: new Date(p.clock().getTime() + 60 * 86400e3).toISOString() };
      },

      async publish({ job, state, save, account }) {
        if (p.opts.authExpiredOnce && !p.tokenRefreshed) {
          p.calls.push("auth-rejected");
          throw new PublishError("Token ditolak platform (401).", { code: "AUTH_EXPIRED", retryable: false });
        }

        // 1. Unggah
        if (!state.uploadId) {
          p.calls.push("upload");
          if (p.opts.failUpload > 0) {
            p.opts.failUpload--;
            throw new PublishError("Koneksi terputus saat mengunggah.", { code: "NETWORK" });
          }
          const uploadId = `up_${job.idempotency_key || job.id}`;
          p.uploads.set(uploadId, { polls: 0 });
          await save({ uploadId }, "uploading");
        }

        // 2. Menunggu platform memproses
        if (!state.processed) {
          const u = p.uploads.get(state.uploadId) || { polls: 0 };
          p.uploads.set(state.uploadId, u);
          if (u.polls < p.opts.processingPolls) {
            u.polls++;
            p.calls.push("poll-pending");
            return { status: "pending", retryAfterSec: 5, step: "processing_platform" };
          }
          await save({ processed: true }, "publishing");
        }

        // 3. Publish (dengan rekonsiliasi bila percobaan sebelumnya putus di tengah)
        if (!state.externalId) {
          if (state.publishStartedAt) {
            const found = p.posts.find((x) => x.uploadId === state.uploadId);
            if (found) {
              p.calls.push("reconcile-found");
              await save({ externalId: found.id });
            }
          }
          if (!state.externalId) {
            await save({ publishStartedAt: p.clock().toISOString() }, "publishing");
            p.calls.push("publish");
            if (p.opts.rejectPermanent) throw new PublishError("Platform menolak video (pelanggaran kebijakan).", { code: "PLATFORM_REJECTED", retryable: false });
            if (p.posts.some((x) => x.uploadId === state.uploadId)) {
              p.duplicatePublishAttempts++;
              throw new PublishError("Container ini sudah dipublikasikan.", { code: "ALREADY_PUBLISHED", retryable: false });
            }
            const post = { id: `mock_${platform}_${p.instanceId}_${p.posts.length + 1}`, uploadId: state.uploadId, payload: job.payload };
            p.posts.push(post);
            if (p.opts.failPublishAfterAccept > 0) {
              p.opts.failPublishAfterAccept--;
              throw new PublishError("Timeout menunggu respons publish.", { code: "NETWORK" });
            }
            await save({ externalId: post.id });
          }
        }

        const privateOnly = account?.capabilities?.can_publish_public === false;
        return {
          status: "published",
          externalId: state.externalId,
          permalink: `https://mock.example/${platform}/${state.externalId}`,
          visibility: p.opts.visibility || (privateOnly ? "private" : "public"),
          metadata: { mock: true },
        };
      },
    };
  }
}

module.exports = { MockPlatform };
