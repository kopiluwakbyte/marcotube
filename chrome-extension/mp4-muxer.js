/* Pure-JS ISO BMFF MP4 Muxer: merges fragmented MP4 video + M4A audio into a classic fast-start .mp4 */
(() => {
  "use strict";

  const te = new TextEncoder();

  function u32(v, o) {
    return v.getUint32(o, false);
  }

  function i32(v, o) {
    return v.getInt32(o, false);
  }

  function u64(v, o) {
    const hi = v.getUint32(o, false);
    const lo = v.getUint32(o + 4, false);
    return hi * 4294967296 + lo;
  }

  function boxType(bytes, o) {
    return String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  }

  function iterBoxes(bytes, start = 0, end = bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxes = [];
    let pos = start;
    while (pos + 8 <= end) {
      let size = u32(dv, pos);
      const type = boxType(bytes, pos + 4);
      let hdr = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        size = u64(dv, pos + 8);
        hdr = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < hdr || pos + size > end) break;
      boxes.push({ type, start: pos, dataStart: pos + hdr, end: pos + size, size, hdr });
      pos += size;
    }
    return boxes;
  }

  function findBox(bytes, type, start = 0, end = bytes.length) {
    return iterBoxes(bytes, start, end).find((b) => b.type === type) || null;
  }

  function concatU8(parts) {
    let total = 0;
    for (const p of parts) total += p.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }

  function makeBox(type, ...payloads) {
    let size = 8;
    for (const p of payloads) size += p.byteLength;
    const out = new Uint8Array(size);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, size, false);
    out.set(te.encode(type), 4);
    let offset = 8;
    for (const p of payloads) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }

  function makeFullBox(type, version, flags, ...payloads) {
    const vf = new Uint8Array(4);
    const dv = new DataView(vf.buffer);
    dv.setUint32(0, ((version & 0xff) << 24) | (flags & 0xffffff), false);
    return makeBox(type, vf, ...payloads);
  }

  function parseMvhd(bytes, box) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ver = bytes[box.dataStart];
    if (ver === 1) {
      return {
        version: 1,
        timescale: u32(dv, box.dataStart + 20),
        duration: u64(dv, box.dataStart + 24),
        raw: bytes.slice(box.start, box.end),
      };
    }
    return {
      version: 0,
      timescale: u32(dv, box.dataStart + 12),
      duration: u32(dv, box.dataStart + 16),
      raw: bytes.slice(box.start, box.end),
    };
  }

  function parseMdhd(bytes, box) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ver = bytes[box.dataStart];
    if (ver === 1) {
      return {
        version: 1,
        timescale: u32(dv, box.dataStart + 20),
        duration: u64(dv, box.dataStart + 24),
      };
    }
    return {
      version: 0,
      timescale: u32(dv, box.dataStart + 12),
      duration: u32(dv, box.dataStart + 16),
    };
  }

  function parseTrexDefaults(bytes, moovBox) {
    const defaults = { duration: 0, size: 0, flags: 0 };
    const mvex = findBox(bytes, "mvex", moovBox.dataStart, moovBox.end);
    if (!mvex) return defaults;
    const trex = findBox(bytes, "trex", mvex.dataStart, mvex.end);
    if (!trex || trex.end - trex.dataStart < 24) return defaults;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    defaults.duration = u32(dv, trex.dataStart + 12);
    defaults.size = u32(dv, trex.dataStart + 16);
    defaults.flags = u32(dv, trex.dataStart + 20);
    return defaults;
  }

  function parseTrackFromFragmentedMp4(bytes, isVideo) {
    const top = iterBoxes(bytes);
    const moov = top.find((b) => b.type === "moov");
    if (!moov) throw new Error("MP4 tidak memiliki box moov.");

    const mvhdBox = findBox(bytes, "mvhd", moov.dataStart, moov.end);
    const trakBox = findBox(bytes, "trak", moov.dataStart, moov.end);
    if (!mvhdBox || !trakBox) throw new Error("MP4 tidak memiliki mvhd atau trak.");

    const mvhd = parseMvhd(bytes, mvhdBox);
    const trex = parseTrexDefaults(bytes, moov);

    const tkhdBox = findBox(bytes, "tkhd", trakBox.dataStart, trakBox.end);
    const edtsBox = findBox(bytes, "edts", trakBox.dataStart, trakBox.end);
    const mdiaBox = findBox(bytes, "mdia", trakBox.dataStart, trakBox.end);
    if (!tkhdBox || !mdiaBox) throw new Error("Box tkhd/mdia tidak ditemukan.");

    const mdhdBox = findBox(bytes, "mdhd", mdiaBox.dataStart, mdiaBox.end);
    const hdlrBox = findBox(bytes, "hdlr", mdiaBox.dataStart, mdiaBox.end);
    const minfBox = findBox(bytes, "minf", mdiaBox.dataStart, mdiaBox.end);
    if (!mdhdBox || !hdlrBox || !minfBox) throw new Error("Box mdhd/hdlr/minf tidak lengkap.");

    const mdhd = parseMdhd(bytes, mdhdBox);
    const mediaHdrBox =
      findBox(bytes, isVideo ? "vmhd" : "smhd", minfBox.dataStart, minfBox.end) ||
      findBox(bytes, "nmhd", minfBox.dataStart, minfBox.end);
    const dinfBox = findBox(bytes, "dinf", minfBox.dataStart, minfBox.end);
    const stblBox = findBox(bytes, "stbl", minfBox.dataStart, minfBox.end);
    if (!dinfBox || !stblBox) throw new Error("Box dinf/stbl tidak lengkap.");

    const stsdBox = findBox(bytes, "stsd", stblBox.dataStart, stblBox.end);
    if (!stsdBox) throw new Error("Box stsd tidak ditemukan.");

    // Extract chunks & samples from moof + mdat pairs
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = [];
    const sampleDurations = [];
    const sampleSizes = [];
    const sampleCtos = [];
    const syncSamples = [];
    let hasNonZeroCto = false;
    let hasNegativeCto = false;
    let totalMediaDuration = 0;
    let sampleIndex = 0; // 1-based for stss

    for (let i = 0; i < top.length; i += 1) {
      if (top[i].type !== "moof") continue;
      const moof = top[i];
      // Find associated mdat right after moof
      const mdat = top[i + 1] && top[i + 1].type === "mdat" ? top[i + 1] : null;
      if (!mdat) continue;

      const traf = findBox(bytes, "traf", moof.dataStart, moof.end);
      if (!traf) continue;

      const tfhd = findBox(bytes, "tfhd", traf.dataStart, traf.end);
      let baseDataOffset = moof.start;
      let defDur = trex.duration;
      let defSize = trex.size;
      let defFlags = trex.flags;

      if (tfhd) {
        const tfFlags = u32(dv, tfhd.dataStart) & 0xffffff;
        let p = tfhd.dataStart + 8; // skip version+flags + track_id
        if (tfFlags & 0x000001) {
          baseDataOffset = u64(dv, p);
          p += 8;
        }
        if (tfFlags & 0x000002) p += 4; // sample_description_index
        if (tfFlags & 0x000008) {
          defDur = u32(dv, p);
          p += 4;
        }
        if (tfFlags & 0x000010) {
          defSize = u32(dv, p);
          p += 4;
        }
        if (tfFlags & 0x000020) {
          defFlags = u32(dv, p);
          p += 4;
        }
      }

      const truns = iterBoxes(bytes, traf.dataStart, traf.end).filter((b) => b.type === "trun");
      for (const trun of truns) {
        const trVer = bytes[trun.dataStart];
        const trFlags = u32(dv, trun.dataStart) & 0xffffff;
        const count = u32(dv, trun.dataStart + 4);
        let p = trun.dataStart + 8;

        let dataStart = mdat.dataStart;
        if (trFlags & 0x000001) {
          const dataOffset = i32(dv, p);
          p += 4;
          const computed = baseDataOffset + dataOffset;
          if (computed >= mdat.dataStart && computed <= mdat.end) {
            dataStart = computed;
          }
        }

        let firstSampleFlags = null;
        if (trFlags & 0x000004) {
          firstSampleFlags = u32(dv, p);
          p += 4;
        }

        const chunkStartTime = totalMediaDuration / (mdhd.timescale || 1);
        let chunkByteLen = 0;

        for (let s = 0; s < count; s += 1) {
          sampleIndex += 1;
          let dur = defDur;
          let sz = defSize;
          let sFlags = s === 0 && firstSampleFlags !== null ? firstSampleFlags : defFlags;
          let cto = 0;

          if (trFlags & 0x000100) {
            dur = u32(dv, p);
            p += 4;
          }
          if (trFlags & 0x000200) {
            sz = u32(dv, p);
            p += 4;
          }
          if (trFlags & 0x000400) {
            sFlags = u32(dv, p);
            p += 4;
          }
          if (trFlags & 0x000800) {
            cto = trVer === 0 ? u32(dv, p) : i32(dv, p);
            p += 4;
            if (cto !== 0) hasNonZeroCto = true;
            if (cto < 0) hasNegativeCto = true;
          }

          sampleDurations.push(dur);
          sampleSizes.push(sz);
          sampleCtos.push(cto);
          totalMediaDuration += dur;
          chunkByteLen += sz;

          if (isVideo) {
            // Bit 16 (0x00010000) is sample_is_non_sync_sample
            const isNonSync = (sFlags & 0x00010000) !== 0;
            if (!isNonSync) syncSamples.push(sampleIndex);
          }
        }

        if (count > 0 && chunkByteLen > 0) {
          const sliceEnd = Math.min(dataStart + chunkByteLen, bytes.length);
          chunks.push({
            sampleCount: count,
            timeSec: chunkStartTime,
            data: bytes.subarray(dataStart, sliceEnd),
          });
        }
      }
    }

    if (sampleSizes.length === 0 || chunks.length === 0) {
      throw new Error(`Track ${isVideo ? "video" : "audio"} tidak memiliki sampel fMP4.`);
    }

    return {
      isVideo,
      mvhd,
      mdhd,
      totalMediaDuration,
      tkhdRaw: bytes.slice(tkhdBox.start, tkhdBox.end),
      edtsRaw: edtsBox ? bytes.slice(edtsBox.start, edtsBox.end) : null,
      mdhdRaw: bytes.slice(mdhdBox.start, mdhdBox.end),
      hdlrRaw: bytes.slice(hdlrBox.start, hdlrBox.end),
      mediaHdrRaw: mediaHdrBox ? bytes.slice(mediaHdrBox.start, mediaHdrBox.end) : null,
      dinfRaw: bytes.slice(dinfBox.start, dinfBox.end),
      stsdRaw: bytes.slice(stsdBox.start, stsdBox.end),
      chunks,
      sampleDurations,
      sampleSizes,
      sampleCtos,
      hasNonZeroCto,
      hasNegativeCto,
      syncSamples,
    };
  }

  function patchMvhd(rawMvhd, durationMovieUnits, nextTrackId) {
    const out = rawMvhd.slice();
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const ver = out[8];
    if (ver === 1) {
      const hi = Math.floor(durationMovieUnits / 4294967296);
      const lo = durationMovieUnits >>> 0;
      dv.setUint32(32, hi, false);
      dv.setUint32(36, lo, false);
      dv.setUint32(out.length - 4, nextTrackId, false);
    } else {
      dv.setUint32(24, Math.min(0xffffffff, Math.round(durationMovieUnits)), false);
      dv.setUint32(out.length - 4, nextTrackId, false);
    }
    return out;
  }

  function patchTkhd(rawTkhd, trackId, durationMovieUnits) {
    const out = rawTkhd.slice();
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const ver = out[8];
    if (ver === 1) {
      dv.setUint32(28, trackId, false);
      const hi = Math.floor(durationMovieUnits / 4294967296);
      const lo = durationMovieUnits >>> 0;
      dv.setUint32(36, hi, false);
      dv.setUint32(40, lo, false);
    } else {
      dv.setUint32(20, trackId, false);
      dv.setUint32(28, Math.min(0xffffffff, Math.round(durationMovieUnits)), false);
    }
    return out;
  }

  function patchEdts(rawEdts, oldMovieTimescale, newMovieTimescale) {
    if (!rawEdts) return null;
    if (!oldMovieTimescale || oldMovieTimescale === newMovieTimescale) {
      return rawEdts.slice();
    }
    const out = rawEdts.slice();
    const elst = findBox(out, "elst", 8, out.length);
    if (!elst) return out;
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const ver = out[elst.dataStart];
    const count = u32(dv, elst.dataStart + 4);
    let p = elst.dataStart + 8;
    const scale = newMovieTimescale / oldMovieTimescale;
    for (let i = 0; i < count; i += 1) {
      if (ver === 1) {
        const segDur = u64(dv, p);
        const scaled = Math.round(segDur * scale);
        dv.setUint32(p, Math.floor(scaled / 4294967296), false);
        dv.setUint32(p + 4, scaled >>> 0, false);
        p += 20;
      } else {
        const segDur = u32(dv, p);
        const scaled = Math.min(0xffffffff, Math.round(segDur * scale));
        dv.setUint32(p, scaled, false);
        p += 12;
      }
    }
    return out;
  }

  function patchMdhd(rawMdhd, totalMediaDuration) {
    const out = rawMdhd.slice();
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const ver = out[8];
    if (ver === 1) {
      const hi = Math.floor(totalMediaDuration / 4294967296);
      const lo = totalMediaDuration >>> 0;
      dv.setUint32(32, hi, false);
      dv.setUint32(36, lo, false);
    } else {
      dv.setUint32(24, Math.min(0xffffffff, Math.round(totalMediaDuration)), false);
    }
    return out;
  }

  function buildStts(durations) {
    const runs = [];
    for (let i = 0; i < durations.length; i += 1) {
      const d = durations[i];
      if (runs.length && runs[runs.length - 1].dur === d) {
        runs[runs.length - 1].cnt += 1;
      } else {
        runs.push({ cnt: 1, dur: d });
      }
    }
    const buf = new Uint8Array(4 + runs.length * 8);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, runs.length, false);
    let p = 4;
    for (const r of runs) {
      dv.setUint32(p, r.cnt, false);
      dv.setUint32(p + 4, r.dur, false);
      p += 8;
    }
    return makeFullBox("stts", 0, 0, buf);
  }

  function buildCtts(ctos, hasNegative) {
    const runs = [];
    for (let i = 0; i < ctos.length; i += 1) {
      const c = ctos[i];
      if (runs.length && runs[runs.length - 1].val === c) {
        runs[runs.length - 1].cnt += 1;
      } else {
        runs.push({ cnt: 1, val: c });
      }
    }
    const buf = new Uint8Array(4 + runs.length * 8);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, runs.length, false);
    let p = 4;
    for (const r of runs) {
      dv.setUint32(p, r.cnt, false);
      if (hasNegative) dv.setInt32(p + 4, r.val, false);
      else dv.setUint32(p + 4, r.val >>> 0, false);
      p += 8;
    }
    return makeFullBox("ctts", hasNegative ? 1 : 0, 0, buf);
  }

  function buildStss(syncSamples) {
    const buf = new Uint8Array(4 + syncSamples.length * 4);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, syncSamples.length, false);
    for (let i = 0; i < syncSamples.length; i += 1) {
      dv.setUint32(4 + i * 4, syncSamples[i], false);
    }
    return makeFullBox("stss", 0, 0, buf);
  }

  function buildStsc(chunks) {
    const entries = [];
    for (let i = 0; i < chunks.length; i += 1) {
      const spc = chunks[i].sampleCount;
      if (!entries.length || entries[entries.length - 1].spc !== spc) {
        entries.push({ firstChunk: i + 1, spc, sdi: 1 });
      }
    }
    const buf = new Uint8Array(4 + entries.length * 12);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, entries.length, false);
    let p = 4;
    for (const e of entries) {
      dv.setUint32(p, e.firstChunk, false);
      dv.setUint32(p + 4, e.spc, false);
      dv.setUint32(p + 8, e.sdi, false);
      p += 12;
    }
    return makeFullBox("stsc", 0, 0, buf);
  }

  function buildStsz(sizes) {
    const buf = new Uint8Array(8 + sizes.length * 4);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0, false); // sample_size = 0 (variable)
    dv.setUint32(4, sizes.length, false);
    for (let i = 0; i < sizes.length; i += 1) {
      dv.setUint32(8 + i * 4, sizes[i], false);
    }
    return makeFullBox("stsz", 0, 0, buf);
  }

  function buildStcoOrCo64(offsets, use64) {
    if (use64) {
      const buf = new Uint8Array(4 + offsets.length * 8);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, offsets.length, false);
      let p = 4;
      for (const off of offsets) {
        dv.setUint32(p, Math.floor(off / 4294967296), false);
        dv.setUint32(p + 4, off >>> 0, false);
        p += 8;
      }
      return makeFullBox("co64", 0, 0, buf);
    }
    const buf = new Uint8Array(4 + offsets.length * 4);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, offsets.length, false);
    for (let i = 0; i < offsets.length; i += 1) {
      dv.setUint32(4 + i * 4, offsets[i], false);
    }
    return makeFullBox("stco", 0, 0, buf);
  }

  function buildTrak(track, trackId, movieTimescale, chunkOffsets, use64) {
    const trackMovieDuration = Math.round(
      (track.totalMediaDuration / (track.mdhd.timescale || 1)) * movieTimescale
    );
    const tkhd = patchTkhd(track.tkhdRaw, trackId, trackMovieDuration);
    const edts = patchEdts(track.edtsRaw, track.mvhd.timescale, movieTimescale);
    const mdhd = patchMdhd(track.mdhdRaw, track.totalMediaDuration);

    const stblChildren = [
      track.stsdRaw,
      buildStts(track.sampleDurations),
    ];
    if (track.isVideo && track.hasNonZeroCto) {
      stblChildren.push(buildCtts(track.sampleCtos, track.hasNegativeCto));
    }
    if (track.isVideo && track.syncSamples.length > 0 && track.syncSamples.length < track.sampleSizes.length) {
      stblChildren.push(buildStss(track.syncSamples));
    }
    stblChildren.push(
      buildStsc(track.chunks),
      buildStsz(track.sampleSizes),
      buildStcoOrCo64(chunkOffsets, use64)
    );

    const stbl = makeBox("stbl", ...stblChildren);
    const minfParts = [];
    if (track.mediaHdrRaw) minfParts.push(track.mediaHdrRaw);
    minfParts.push(track.dinfRaw, stbl);
    const minf = makeBox("minf", ...minfParts);
    const mdia = makeBox("mdia", mdhd, track.hdlrRaw, minf);

    const trakParts = [tkhd];
    if (edts) trakParts.push(edts);
    trakParts.push(mdia);
    return makeBox("trak", ...trakParts);
  }

  function buildFtyp() {
    const payload = concatU8([
      te.encode("isom"),
      new Uint8Array([0, 0, 2, 0]), // minor version 512
      te.encode("isom"),
      te.encode("iso2"),
      te.encode("avc1"),
      te.encode("mp41"),
    ]);
    return makeBox("ftyp", payload);
  }

  /**
   * Merge a YouTube fragmented MP4 video Uint8Array + fragmented M4A audio Uint8Array
   * into an array of Uint8Array parts representing a classic fast-start .mp4 file.
   */
  function muxMp4Parts(videoBytes, audioBytes) {
    const vTrack = parseTrackFromFragmentedMp4(videoBytes, true);
    const aTrack = parseTrackFromFragmentedMp4(audioBytes, false);

    const movieTimescale = vTrack.mvhd.timescale || 1000;
    const vDurMovie = Math.round((vTrack.totalMediaDuration / (vTrack.mdhd.timescale || 1)) * movieTimescale);
    const aDurMovie = Math.round((aTrack.totalMediaDuration / (aTrack.mdhd.timescale || 1)) * movieTimescale);
    const movieDuration = Math.max(vDurMovie, aDurMovie);

    // Chronologically interleave video and audio chunks inside a single mdat
    const interleaved = [];
    let vi = 0;
    let ai = 0;
    while (vi < vTrack.chunks.length || ai < aTrack.chunks.length) {
      if (
        vi < vTrack.chunks.length &&
        (ai >= aTrack.chunks.length || vTrack.chunks[vi].timeSec <= aTrack.chunks[ai].timeSec)
      ) {
        interleaved.push({ isVideo: true, idx: vi, data: vTrack.chunks[vi].data });
        vi += 1;
      } else {
        interleaved.push({ isVideo: false, idx: ai, data: aTrack.chunks[ai].data });
        ai += 1;
      }
    }

    let mdatPayloadSize = 0;
    for (const item of interleaved) mdatPayloadSize += item.data.byteLength;

    const ftyp = buildFtyp();
    const mvhd = patchMvhd(vTrack.mvhd.raw, movieDuration, 3);
    const use64Mdat = mdatPayloadSize + 8 > 0xffffffff;
    const mdatHeaderSize = use64Mdat ? 16 : 8;

    // Pass 1: measure moov size with placeholder offsets
    const zeroV = new Array(vTrack.chunks.length).fill(0);
    const zeroA = new Array(aTrack.chunks.length).fill(0);
    const probeMoov32 = makeBox(
      "moov",
      mvhd,
      buildTrak(vTrack, 1, movieTimescale, zeroV, false),
      buildTrak(aTrack, 2, movieTimescale, zeroA, false)
    );
    const use64Offsets = ftyp.byteLength + probeMoov32.byteLength + mdatHeaderSize + mdatPayloadSize > 0xffffffff;
    const moovSize = use64Offsets
      ? makeBox(
          "moov",
          mvhd,
          buildTrak(vTrack, 1, movieTimescale, zeroV, true),
          buildTrak(aTrack, 2, movieTimescale, zeroA, true)
        ).byteLength
      : probeMoov32.byteLength;

    // Pass 2: compute exact chunk offsets in final file
    const vOffsets = new Array(vTrack.chunks.length);
    const aOffsets = new Array(aTrack.chunks.length);
    let cursor = ftyp.byteLength + moovSize + mdatHeaderSize;
    for (const item of interleaved) {
      if (item.isVideo) vOffsets[item.idx] = cursor;
      else aOffsets[item.idx] = cursor;
      cursor += item.data.byteLength;
    }

    const finalMoov = makeBox(
      "moov",
      mvhd,
      buildTrak(vTrack, 1, movieTimescale, vOffsets, use64Offsets),
      buildTrak(aTrack, 2, movieTimescale, aOffsets, use64Offsets)
    );

    const mdatHeader = new Uint8Array(mdatHeaderSize);
    const mdv = new DataView(mdatHeader.buffer);
    if (use64Mdat) {
      mdv.setUint32(0, 1, false);
      mdatHeader.set(te.encode("mdat"), 4);
      const totalMdat = mdatPayloadSize + 16;
      mdv.setUint32(8, Math.floor(totalMdat / 4294967296), false);
      mdv.setUint32(12, totalMdat >>> 0, false);
    } else {
      mdv.setUint32(0, mdatPayloadSize + 8, false);
      mdatHeader.set(te.encode("mdat"), 4);
    }

    const parts = [ftyp, finalMoov, mdatHeader];
    for (const item of interleaved) {
      parts.push(item.data);
    }
    return parts;
  }

  if (typeof globalThis !== "undefined") {
    globalThis.MarcoTubeMp4Muxer = { muxMp4Parts };
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { muxMp4Parts };
  }
})();
