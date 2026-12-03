//! Native development harness: `CY_FIX=<dir> cargo test -p cycle_year_core --test native -- --nocapture`.
//! Each <name>.model.json is encoded, decoded, and compared with <name>.bundle.json.
use cycle_year_core::{decode, encode, trace, Mem, Params, Pod};

struct Heap {
    used: usize,
}
impl Mem for Heap {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let bytes = n * core::mem::size_of::<T>();
        if self.used + bytes > 1024 * 1024 * 1024 {
            return None;
        }
        self.used += bytes;
        Some(Box::leak(vec![T::default(); n].into_boxed_slice()))
    }
    fn take_static<T: Pod>(n: usize) -> Option<&'static mut [T]> {
        Some(Box::leak(vec![T::default(); n].into_boxed_slice()))
    }
}

#[test]
fn fixtures() {
    let Ok(dir) = std::env::var("CY_FIX") else { return };
    let only = std::env::var("CY_ONLY").ok();
    let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| {
        let n = e.unwrap().file_name().into_string().unwrap();
        n.strip_suffix(".model.json").map(|s| s.to_string())
    }).collect();
    names.sort();
    let mut fails = 0;
    for name in names {
        if let Some(o) = &only { if !name.contains(o.as_str()) { continue; } }
        let model = std::fs::read(format!("{dir}/{name}.model.json")).unwrap();
        let want = std::fs::read(format!("{dir}/{name}.bundle.json")).ok();
        let mut h = Heap { used: 0 };
        let t0 = std::time::Instant::now();
        let e = encode(&mut h, &model, Params::DEFAULT);
        let te = t0.elapsed();
        if e.status != 0 {
            println!("{name}: encode status {} {}", e.status, String::from_utf8_lossy(e.data));
            if !name.starts_with("bad-") { fails += 1; }
            continue;
        }
        let card = e.data.to_vec();
        let enc_mem = h.used;
        let mut h = Heap { used: 0 };
        let t1 = std::time::Instant::now();
        let d = decode(&mut h, &card, Params::DEFAULT);
        let td = t1.elapsed();
        if d.status != 0 {
            println!("{name}: {} bytes; DECODE status {} {}", card.len(), d.status, String::from_utf8_lossy(d.data));
            fails += 1;
            continue;
        }
        let ok = want.as_deref().map(|w| w == d.data);
        if ok == Some(false) {
            let w = want.unwrap();
            let pos = w.iter().zip(d.data.iter()).position(|(a, b)| a != b).unwrap_or(w.len().min(d.data.len()));
            let lo = pos.saturating_sub(200);
            println!("{name}: {} bytes; MISMATCH at {pos} (want {} got {})\n want: {}\n  got: {}", card.len(), w.len(), d.data.len(),
                String::from_utf8_lossy(&w[lo..(pos + 120).min(w.len())]), String::from_utf8_lossy(&d.data[lo..(pos + 120).min(d.data.len())]));
            fails += 1;
            continue;
        }
        let tuning = ["power-tracker", "copper-iud", "combined-pill", "pt-coarse1"].contains(&name.as_str()) || std::env::var("CY_ALL").is_ok();
        if !tuning { println!("{name}: round trip ok={:?}", ok); continue; }
        println!("{name}: {} bytes, bundle ok={:?}, enc {:?} ({} KiB), dec {:?} ({} KiB)", card.len(), ok, te, enc_mem / 1024, td, h.used / 1024);
        if std::env::var("CY_TRACE").is_ok() {
            let mut h = Heap { used: 0 };
            let t = trace(&mut h, &card, Params::DEFAULT);
            std::fs::write(format!("{dir}/{name}.trace.json"), t.data).unwrap();
            if t.status != 0 { println!("trace failed: {}", String::from_utf8_lossy(t.data)); }
        }
    }
    assert_eq!(fails, 0);
}
