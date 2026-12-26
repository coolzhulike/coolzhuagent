//! 读缓存只发布完整快照。未命中的线程在锁外读库，返回时校验加载期间有无写者。
//! 每类快照共享一代编号。其他键的写入至多让一次冷读不填缓存，已有热键不受影响。
use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

struct Snapshots<K, V>(Mutex<(u64, HashMap<K, V>)>);

impl<K: Eq + Hash, V: Clone> Snapshots<K, V> {
    fn new() -> Self {
        Self(Mutex::new((0, HashMap::new())))
    }

    fn read<E>(&self, key: K, load: impl FnOnce() -> Result<V, E>) -> Result<V, E> {
        let generation = {
            let state = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(value) = state.1.get(&key) {
                return Ok(value.clone());
            }
            state.0
        };
        let value = load()?;
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if generation == state.0 {
            state.1.entry(key).or_insert_with(|| value.clone());
        }
        Ok(value)
    }

    fn change(&self, update: impl FnOnce(&mut HashMap<K, V>)) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.0 = state.0.wrapping_add(1);
        update(&mut state.1);
    }

    fn cached<E>(&self, key: K, load: impl FnOnce() -> Result<V, E>) -> Result<V, E> {
        // 单元测试经常在同一路径删库重建。非测试构建由 session_cache_baseline 单独验证。
        if cfg!(test) {
            load()
        } else {
            self.read(key, load)
        }
    }
}

type SessionKey = (PathBuf, String);
type VectorKey = (PathBuf, String, String);
type Vectors = HashMap<String, Vec<f32>>;
type Messages = Vec<crate::PersistedChatMessage>;

fn vectors() -> &'static Snapshots<VectorKey, Vectors> {
    static CACHE: OnceLock<Snapshots<VectorKey, Vectors>> = OnceLock::new();
    CACHE.get_or_init(Snapshots::new)
}

fn superseded() -> &'static Snapshots<SessionKey, HashSet<String>> {
    static CACHE: OnceLock<Snapshots<SessionKey, HashSet<String>>> = OnceLock::new();
    CACHE.get_or_init(Snapshots::new)
}

fn rooms() -> &'static Snapshots<SessionKey, Messages> {
    static CACHE: OnceLock<Snapshots<SessionKey, Messages>> = OnceLock::new();
    CACHE.get_or_init(Snapshots::new)
}

pub(crate) fn memory_vectors(
    path: &Path,
    session: &str,
    model: &str,
    load: impl FnOnce() -> rusqlite::Result<Vectors>,
) -> rusqlite::Result<Vectors> {
    vectors().cached((path.into(), session.into(), model.into()), load)
}

/// 磁盘主键是 (session_id, bead_id)。换模型会覆盖旧向量，不能只更新本模型的热键。
pub(crate) fn invalidate_vectors(path: &Path, session: &str) {
    vectors().change(|cache| cache.retain(|(db, id, _), _| db != path || id != session));
}

pub(crate) fn superseded_ids(
    path: &Path,
    session: &str,
    load: impl FnOnce() -> rusqlite::Result<HashSet<String>>,
) -> rusqlite::Result<HashSet<String>> {
    superseded().cached((path.into(), session.into()), load)
}

pub(crate) fn invalidate_superseded(path: &Path, session: &str) {
    superseded().change(|cache| {
        cache.remove(&(path.into(), session.into()));
    });
}

pub(crate) fn room_messages(
    path: &Path,
    room: &str,
    load: impl FnOnce() -> rusqlite::Result<Messages>,
) -> rusqlite::Result<Messages> {
    rooms().cached((path.into(), room.into()), load)
}

pub(crate) fn room_messages_upsert_cached(path: &Path, room: &str, written: Messages) {
    if written.is_empty() {
        return;
    }
    rooms().change(|cache| {
        let Some(existing) = cache.get_mut(&(path.into(), room.into())) else {
            return;
        };
        for message in written {
            if let Some(old) = existing.iter_mut().find(|item| item.id == message.id) {
                *old = message;
            } else {
                existing.push(message);
            }
        }
        existing.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    });
}

pub(crate) fn room_messages_invalidate(path: &Path, room: &str) {
    rooms().change(|cache| {
        cache.remove(&(path.into(), room.into()));
    });
}

pub(crate) fn room_messages_invalidate_all(path: &Path) {
    rooms().change(|cache| cache.retain(|(db, _), _| db != path));
}

pub(crate) fn room_messages_invalidate_everywhere() {
    rooms().change(HashMap::clear);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_read_never_overrides_invalidation_or_a_newer_value() {
        let cache = Snapshots::new();
        let old = cache.read("room", || {
            cache.change(|entries| {
                entries.insert("room", 2);
            });
            Ok::<_, ()>(1)
        });
        assert_eq!(old, Ok(1));
        assert_eq!(cache.read("room", || Err(())), Ok(2));
        cache.change(HashMap::clear);
        let old = cache.read("room", || {
            cache.change(HashMap::clear);
            Ok::<_, ()>(3)
        });
        assert_eq!(old, Ok(3));
        assert_eq!(cache.read("room", || Err(())), Err(()));
        assert_eq!(cache.read("room", || Ok::<_, ()>(4)), Ok(4));
    }
}
