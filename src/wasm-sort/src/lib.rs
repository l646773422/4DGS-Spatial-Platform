#![no_std]
#![allow(clippy::missing_safety_doc)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::*;
use core::panic::PanicInfo;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    #[cfg(target_arch = "wasm32")]
    core::arch::wasm32::unreachable();
    #[cfg(not(target_arch = "wasm32"))]
    loop {}
}

const BUCKETS: usize = 4096;
const RADIX_BINS: usize = 2048;

static mut HIST_4096: [u32; BUCKETS] = [0; BUCKETS];
static mut RADIX_H0: [u32; RADIX_BINS] = [0; RADIX_BINS];
static mut RADIX_H1: [u32; RADIX_BINS] = [0; RADIX_BINS];
static mut RADIX_H2: [u32; RADIX_BINS] = [0; RADIX_BINS];

// Simple growable linear-memory arena placed strictly above initial stack/data pages.
// Permanent static buffers (e.g., ObjectRenderer asset positions) grow upward from
// ARENA_BASE; transient per-call scratch lives above STATIC_END.
static mut ARENA_BASE: usize = 0;
static mut ARENA_CAP: usize = 0;
static mut STATIC_USED: usize = 0;

#[inline(always)]
unsafe fn init_arena() {
    if ARENA_BASE == 0 {
        #[cfg(target_arch = "wasm32")]
        let pages = memory_size(0);
        #[cfg(not(target_arch = "wasm32"))]
        let pages = 2usize;
        ARENA_BASE = pages * 65536;
        ARENA_CAP = 0;
        STATIC_USED = 0;
    }
}

#[inline(always)]
unsafe fn ensure_total_bytes(total_bytes: usize) -> bool {
    init_arena();
    if total_bytes <= ARENA_CAP {
        return true;
    }
    let need_pages = (total_bytes - ARENA_CAP + 65535) / 65536;
    #[cfg(target_arch = "wasm32")]
    {
        if memory_grow(0, need_pages) == usize::MAX {
            return false;
        }
    }
    ARENA_CAP += need_pages * 65536;
    true
}

#[inline(always)]
fn align16(n: usize) -> usize {
    (n + 15) & !15
}

/// Reserve `bytes` in the persistent region (for static asset positions) and return
/// its byte offset in linear memory, or 0 on OOM.
#[no_mangle]
pub unsafe extern "C" fn alloc_static(bytes: u32) -> u32 {
    init_arena();
    let offset = align16(STATIC_USED);
    let next = offset + align16(bytes as usize);
    if !ensure_total_bytes(next) {
        return 0;
    }
    STATIC_USED = next;
    (ARENA_BASE + offset) as u32
}

/// Reset the persistent static region (e.g. on dispose/clear).
#[no_mangle]
pub unsafe extern "C" fn reset_static() {
    init_arena();
    STATIC_USED = 0;
}

/// Ensure at least `bytes` of transient scratch memory above the persistent region
/// and return its 16-byte-aligned byte offset, or 0 on OOM.
#[no_mangle]
pub unsafe extern "C" fn ensure_scratch(bytes: u32) -> u32 {
    init_arena();
    let base = align16(STATIC_USED);
    let total = base + align16(bytes as usize);
    if !ensure_total_bytes(total) {
        return 0;
    }
    (ARENA_BASE + base) as u32
}

#[inline(always)]
unsafe fn project_xyz_simd(
    pos: *const f32,
    depths: *mut f32,
    count: usize,
    nbx: f32,
    nby: f32,
    nbz: f32,
) -> (f32, f32) {
    #[allow(unused_assignments)]
    let mut min_d = f32::INFINITY;
    #[allow(unused_assignments)]
    let mut max_d = f32::NEG_INFINITY;
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let vnbx = f32x4_splat(nbx);
        let vnby = f32x4_splat(nby);
        let vnbz = f32x4_splat(nbz);
        let mut vmin = f32x4_splat(f32::INFINITY);
        let mut vmax = f32x4_splat(f32::NEG_INFINITY);

        let simd_end = count & !3;
        while i < simd_end {
            let p = pos.add(i * 3) as *const v128;
            // v0=[x0,y0,z0,x1], v1=[y1,z1,x2,y2], v2=[z2,x3,y3,z3]
            let v0 = v128_load(p);
            let v1 = v128_load(p.add(1));
            let v2 = v128_load(p.add(2));

            let vx01 = i32x4_shuffle::<0, 3, 6, 6>(v0, v1);
            let vx = i32x4_shuffle::<0, 1, 2, 5>(vx01, v2);

            let vy01 = i32x4_shuffle::<1, 4, 7, 7>(v0, v1);
            let vy = i32x4_shuffle::<0, 1, 2, 6>(vy01, v2);

            let vz01 = i32x4_shuffle::<2, 5, 0, 0>(v0, v1);
            let vz = i32x4_shuffle::<0, 1, 4, 7>(vz01, v2);

            let d = f32x4_add(
                f32x4_add(f32x4_mul(vx, vnbx), f32x4_mul(vy, vnby)),
                f32x4_mul(vz, vnbz),
            );
            v128_store(depths.add(i) as *mut v128, d);
            vmin = f32x4_pmin(vmin, d);
            vmax = f32x4_pmax(vmax, d);
            i += 4;
        }

        let m0 = f32x4_extract_lane::<0>(vmin);
        let m1 = f32x4_extract_lane::<1>(vmin);
        let m2 = f32x4_extract_lane::<2>(vmin);
        let m3 = f32x4_extract_lane::<3>(vmin);
        min_d = m0.min(m1).min(m2.min(m3));

        let x0 = f32x4_extract_lane::<0>(vmax);
        let x1 = f32x4_extract_lane::<1>(vmax);
        let x2 = f32x4_extract_lane::<2>(vmax);
        let x3 = f32x4_extract_lane::<3>(vmax);
        max_d = x0.max(x1).max(x2.max(x3));
    }

    while i < count {
        let p3 = i * 3;
        let d = nbx * *pos.add(p3) + nby * *pos.add(p3 + 1) + nbz * *pos.add(p3 + 2);
        *depths.add(i) = d;
        if d < min_d {
            min_d = d;
        }
        if d > max_d {
            max_d = d;
        }
        i += 1;
    }

    (min_d, max_d)
}

#[inline(always)]
unsafe fn project_xyzw_simd(
    pos: *const f32,
    depths: *mut f32,
    count: usize,
    m2: f32,
    m6: f32,
    m10: f32,
    m14: f32,
    mut min_d: f32,
    mut max_d: f32,
) -> (f32, f32) {
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let vm2 = f32x4_splat(m2);
        let vm6 = f32x4_splat(m6);
        let vm10 = f32x4_splat(m10);
        let vm14 = f32x4_splat(m14);
        let mut vmin = f32x4_splat(min_d);
        let mut vmax = f32x4_splat(max_d);

        let simd_end = count & !3;
        while i < simd_end {
            let p = pos.add(i * 4) as *const v128;
            let p0 = v128_load(p);
            let p1 = v128_load(p.add(1));
            let p2 = v128_load(p.add(2));
            let p3 = v128_load(p.add(3));

            let t0 = i32x4_shuffle::<0, 4, 1, 5>(p0, p1); // [x0, x1, y0, y1]
            let t1 = i32x4_shuffle::<0, 4, 1, 5>(p2, p3); // [x2, x3, y2, y3]
            let t2 = i32x4_shuffle::<2, 6, 3, 7>(p0, p1); // [z0, z1, w0, w1]
            let t3 = i32x4_shuffle::<2, 6, 3, 7>(p2, p3); // [z2, z3, w2, w3]

            let vx = i32x4_shuffle::<0, 1, 4, 5>(t0, t1);
            let vy = i32x4_shuffle::<2, 3, 6, 7>(t0, t1);
            let vz = i32x4_shuffle::<0, 1, 4, 5>(t2, t3);

            let d = f32x4_add(
                f32x4_add(f32x4_mul(vx, vm2), f32x4_mul(vy, vm6)),
                f32x4_add(f32x4_mul(vz, vm10), vm14),
            );
            v128_store(depths.add(i) as *mut v128, d);
            vmin = f32x4_pmin(vmin, d);
            vmax = f32x4_pmax(vmax, d);
            i += 4;
        }

        let r0 = f32x4_extract_lane::<0>(vmin);
        let r1 = f32x4_extract_lane::<1>(vmin);
        let r2 = f32x4_extract_lane::<2>(vmin);
        let r3 = f32x4_extract_lane::<3>(vmin);
        min_d = min_d.min(r0.min(r1).min(r2.min(r3)));

        let x0 = f32x4_extract_lane::<0>(vmax);
        let x1 = f32x4_extract_lane::<1>(vmax);
        let x2 = f32x4_extract_lane::<2>(vmax);
        let x3 = f32x4_extract_lane::<3>(vmax);
        max_d = max_d.max(x0.max(x1).max(x2.max(x3)));
    }

    while i < count {
        let p4 = i * 4;
        let d = m2 * *pos.add(p4) + m6 * *pos.add(p4 + 1) + m10 * *pos.add(p4 + 2) + m14;
        *depths.add(i) = d;
        if d < min_d {
            min_d = d;
        }
        if d > max_d {
            max_d = d;
        }
        i += 1;
    }

    (min_d, max_d)
}

#[inline(always)]
unsafe fn bin_depths_4096_simd(
    depths: *const f32,
    buckets: *mut u16,
    hist: *mut u32,
    count: usize,
    min_d: f32,
    scale: f32,
) {
    let mut b = 0usize;
    while b < BUCKETS {
        *hist.add(b) = 0;
        b += 1;
    }

    let mut i = 0usize;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let vmin = f32x4_splat(min_d);
        let vscale = f32x4_splat(scale);
        let vzero = i32x4_splat(0);
        let vmax = i32x4_splat((BUCKETS - 1) as i32);
        let simd_end = count & !3;
        while i < simd_end {
            let vd = v128_load(depths.add(i) as *const v128);
            let vf = f32x4_mul(f32x4_sub(vd, vmin), vscale);
            let vi = i32x4_min(i32x4_max(i32x4_trunc_sat_f32x4(vf), vzero), vmax);
            let b0 = i32x4_extract_lane::<0>(vi) as usize;
            let b1 = i32x4_extract_lane::<1>(vi) as usize;
            let b2 = i32x4_extract_lane::<2>(vi) as usize;
            let b3 = i32x4_extract_lane::<3>(vi) as usize;
            *buckets.add(i) = b0 as u16;
            *buckets.add(i + 1) = b1 as u16;
            *buckets.add(i + 2) = b2 as u16;
            *buckets.add(i + 3) = b3 as u16;
            *hist.add(b0) += 1;
            *hist.add(b1) += 1;
            *hist.add(b2) += 1;
            *hist.add(b3) += 1;
            i += 4;
        }
    }

    while i < count {
        let t = (*depths.add(i) - min_d) * scale;
        let mut bi = t as i32;
        if bi < 0 {
            bi = 0;
        } else if bi >= BUCKETS as i32 {
            bi = (BUCKETS - 1) as i32;
        }
        let bu = bi as usize;
        *buckets.add(i) = bu as u16;
        *hist.add(bu) += 1;
        i += 1;
    }
}

/// 4096-bucket back-to-front counting sort for interleaved xyz positions (gsseq v1/v2/v3/v4).
/// `scratch_ptr` must hold at least `align16(count * 4) + count * 2` bytes.
/// Returns 1 if sorted into `out_ptr`, 0 if depth range <= 1e-6 (caller copies ids directly).
#[no_mangle]
pub unsafe extern "C" fn sort_buckets_4096_xyz(
    ids_ptr: u32,
    pos_ptr: u32,
    count: u32,
    nbx: f32,
    nby: f32,
    nbz: f32,
    out_ptr: u32,
    scratch_ptr: u32,
) -> i32 {
    let n = count as usize;
    if n == 0 {
        return 0;
    }
    let ids = ids_ptr as *const u32;
    let pos = pos_ptr as *const f32;
    let out = out_ptr as *mut u32;
    let depths = scratch_ptr as *mut f32;
    let buckets = (scratch_ptr as usize + align16(n * 4)) as *mut u16;
    let hist = core::ptr::addr_of_mut!(HIST_4096) as *mut u32;

    let (min_d, max_d) = project_xyz_simd(pos, depths, n, nbx, nby, nbz);
    let range = max_d - min_d;
    if !(range > 1e-6) {
        return 0;
    }

    let scale = 4095.0f32 / range;
    bin_depths_4096_simd(depths, buckets, hist, n, min_d, scale);

    // Descending (back-to-front) prefix sum: highest bucket index first.
    let mut sum = 0u32;
    let mut b = BUCKETS;
    while b > 0 {
        b -= 1;
        let c = *hist.add(b);
        *hist.add(b) = sum;
        sum += c;
    }

    let mut i = 0usize;
    while i < n {
        let bi = *buckets.add(i) as usize;
        let dst = *hist.add(bi) as usize;
        *hist.add(bi) = (dst + 1) as u32;
        *out.add(dst) = *ids.add(i);
        i += 1;
    }
    1
}

/// Multi-pose 4096-bucket ascending-z counting sort for ObjectRenderer (xyzw positions).
/// `poses_meta_ptr` holds `pose_count` records of 8 u32/f32 values (32 bytes each):
///   [0] pos_ptr (u32), [1] item_count (u32), [2] start_idx (u32), [3] pose_idx (u32),
///   [4] m2 (f32), [5] m6 (f32), [6] m10 (f32), [7] m14 (f32)
/// `range_out_ptr` receives 2 f32s: [min_d, max_d].
/// `buckets_out_ptr` receives 4096 u32s (post-scatter bucket end offsets for depth splitting).
/// `sorted_out_ptr` receives `total_count * 2` u32s: interleaved (start + i, pose_idx).
/// `scratch_ptr` must hold `align16(total_count * 4) + total_count * 2` bytes.
#[no_mangle]
pub unsafe extern "C" fn sort_static_poses_xyzw(
    poses_meta_ptr: u32,
    pose_count: u32,
    total_count: u32,
    sorted_out_ptr: u32,
    buckets_out_ptr: u32,
    range_out_ptr: u32,
    scratch_ptr: u32,
) -> i32 {
    let n = total_count as usize;
    let pc = pose_count as usize;
    if n == 0 || pc == 0 {
        return 0;
    }
    let meta = poses_meta_ptr as *const u32;
    let depths = scratch_ptr as *mut f32;
    let bins = (scratch_ptr as usize + align16(n * 4)) as *mut u16;
    let hist = buckets_out_ptr as *mut u32;
    let sorted = sorted_out_ptr as *mut u32;

    let mut min_d = f32::INFINITY;
    let mut max_d = f32::NEG_INFINITY;
    let mut offset = 0usize;

    for k in 0..pc {
        let base = k * 8;
        let pos_ptr = *meta.add(base) as *const f32;
        let item_count = *meta.add(base + 1) as usize;
        let m2 = f32::from_bits(*meta.add(base + 4));
        let m6 = f32::from_bits(*meta.add(base + 5));
        let m10 = f32::from_bits(*meta.add(base + 6));
        let m14 = f32::from_bits(*meta.add(base + 7));
        let (lo, hi) = project_xyzw_simd(
            pos_ptr,
            depths.add(offset),
            item_count,
            m2,
            m6,
            m10,
            m14,
            min_d,
            max_d,
        );
        min_d = lo;
        max_d = hi;
        offset += item_count;
    }

    let range_out = range_out_ptr as *mut f32;
    *range_out = min_d;
    *range_out.add(1) = max_d;

    let span = max_d - min_d;
    let inv_span = (BUCKETS - 1) as f32 / if span > 1e-5 { span } else { 1e-5 };
    bin_depths_4096_simd(depths, bins, hist, n, min_d, inv_span);

    // Ascending-z prefix sum (view space -Z forward, so most negative Z is farthest).
    let mut next = 0u32;
    for b in 0..BUCKETS {
        let size = *hist.add(b);
        *hist.add(b) = next;
        next += size;
    }

    offset = 0;
    for k in 0..pc {
        let base = k * 8;
        let item_count = *meta.add(base + 1) as usize;
        let start = *meta.add(base + 2);
        let pose = *meta.add(base + 3);
        let mut i = 0usize;
        while i < item_count {
            let bi = *bins.add(offset + i) as usize;
            let dst = *hist.add(bi) as usize;
            *hist.add(bi) = (dst + 1) as u32;
            let j = dst << 1;
            *sorted.add(j) = start + i as u32;
            *sorted.add(j + 1) = pose;
            i += 1;
        }
        offset += item_count;
    }
    1
}

/// Exact signed float32 descending 3-pass 11-bit radix sort (FTC `sortPositiveDepths`).
/// `scratch_ptr` must hold `3 * align16(count * 4)` bytes (`keys`, `a`, `b`).
#[no_mangle]
pub unsafe extern "C" fn sort_radix_f32(
    ids_ptr: u32,
    depths_ptr: u32,
    count: u32,
    out_ids_ptr: u32,
    out_depths_ptr: u32,
    scratch_ptr: u32,
) -> i32 {
    let n = count as usize;
    if n == 0 {
        return 0;
    }
    let ids = ids_ptr as *const u32;
    let depths_bits = depths_ptr as *const u32;
    let out_ids = out_ids_ptr as *mut u32;
    let out_depths = out_depths_ptr as *mut u32;

    let stride = align16(n * 4);
    let keys = scratch_ptr as *mut u32;
    let mut a = (scratch_ptr as usize + stride) as *mut u32;
    let mut b = (scratch_ptr as usize + stride * 2) as *mut u32;

    let h0 = core::ptr::addr_of_mut!(RADIX_H0) as *mut u32;
    let h1 = core::ptr::addr_of_mut!(RADIX_H1) as *mut u32;
    let h2 = core::ptr::addr_of_mut!(RADIX_H2) as *mut u32;

    for i in 0..RADIX_BINS {
        *h0.add(i) = 0;
        *h1.add(i) = 0;
        *h2.add(i) = 0;
    }

    let mut i = 0usize;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let mask_pos = i32x4_splat(0x7FFF_FFFFu32 as i32);
        let simd_end = n & !3;
        while i < simd_end {
            let v = v128_load(depths_bits.add(i) as *const v128);
            // If sign bit == 1 (negative): keep v; if sign bit == 0: v ^ 0x7FFFFFFF.
            let sign = i32x4_shr(v, 31);
            let flip = v128_andnot(mask_pos, sign);
            let k = v128_xor(v, flip);
            v128_store(keys.add(i) as *mut v128, k);

            let k0 = u32x4_extract_lane::<0>(k) as usize;
            let k1 = u32x4_extract_lane::<1>(k) as usize;
            let k2 = u32x4_extract_lane::<2>(k) as usize;
            let k3 = u32x4_extract_lane::<3>(k) as usize;

            *h0.add(k0 & 2047) += 1;
            *h1.add((k0 >> 11) & 2047) += 1;
            *h2.add(k0 >> 22) += 1;

            *h0.add(k1 & 2047) += 1;
            *h1.add((k1 >> 11) & 2047) += 1;
            *h2.add(k1 >> 22) += 1;

            *h0.add(k2 & 2047) += 1;
            *h1.add((k2 >> 11) & 2047) += 1;
            *h2.add(k2 >> 22) += 1;

            *h0.add(k3 & 2047) += 1;
            *h1.add((k3 >> 11) & 2047) += 1;
            *h2.add(k3 >> 22) += 1;
            i += 4;
        }
    }

    while i < n {
        let v = *depths_bits.add(i);
        let k = if (v & 0x8000_0000) != 0 {
            v
        } else {
            v ^ 0x7FFF_FFFF
        };
        *keys.add(i) = k;
        let ku = k as usize;
        *h0.add(ku & 2047) += 1;
        *h1.add((ku >> 11) & 2047) += 1;
        *h2.add(ku >> 22) += 1;
        i += 1;
    }

    let first_k = *keys as usize;
    let do0 = *h0.add(first_k & 2047) != count;
    let do1 = *h1.add((first_k >> 11) & 2047) != count;
    let do2 = *h2.add(first_k >> 22) != count;
    let mut initialized = false;

    if do0 {
        let mut sum = 0u32;
        for j in 0..RADIX_BINS {
            let c = *h0.add(j);
            *h0.add(j) = sum;
            sum += c;
        }
        for idx in 0..n {
            let slot = (*keys.add(idx) & 2047) as usize;
            let dst = *h0.add(slot) as usize;
            *h0.add(slot) = (dst + 1) as u32;
            *a.add(dst) = idx as u32;
        }
        initialized = true;
    }

    if do1 {
        let mut sum = 0u32;
        for j in 0..RADIX_BINS {
            let c = *h1.add(j);
            *h1.add(j) = sum;
            sum += c;
        }
        if !initialized {
            for idx in 0..n {
                let slot = ((*keys.add(idx) >> 11) & 2047) as usize;
                let dst = *h1.add(slot) as usize;
                *h1.add(slot) = (dst + 1) as u32;
                *a.add(dst) = idx as u32;
            }
            initialized = true;
        } else {
            for idx in 0..n {
                let id = *a.add(idx) as usize;
                let slot = ((*keys.add(id) >> 11) & 2047) as usize;
                let dst = *h1.add(slot) as usize;
                *h1.add(slot) = (dst + 1) as u32;
                *b.add(dst) = id as u32;
            }
            let tmp = a;
            a = b;
            b = tmp;
        }
    }

    if do2 {
        let mut sum = 0u32;
        for j in 0..RADIX_BINS {
            let c = *h2.add(j);
            *h2.add(j) = sum;
            sum += c;
        }
        if !initialized {
            for idx in 0..n {
                let slot = (*keys.add(idx) >> 22) as usize;
                let dst = *h2.add(slot) as usize;
                *h2.add(slot) = (dst + 1) as u32;
                *a.add(dst) = idx as u32;
            }
            initialized = true;
        } else {
            for idx in 0..n {
                let id = *a.add(idx) as usize;
                let slot = (*keys.add(id) >> 22) as usize;
                let dst = *h2.add(slot) as usize;
                *h2.add(slot) = (dst + 1) as u32;
                *b.add(dst) = id as u32;
            }
            let tmp = a;
            a = b;
            let _ = tmp;
        }
    }

    if !initialized {
        core::ptr::copy_nonoverlapping(ids, out_ids, n);
        core::ptr::copy_nonoverlapping(depths_bits, out_depths, n);
    } else {
        for idx in 0..n {
            let src = *a.add(idx) as usize;
            *out_ids.add(idx) = *ids.add(src);
            *out_depths.add(idx) = *depths_bits.add(src);
        }
    }
    1
}
