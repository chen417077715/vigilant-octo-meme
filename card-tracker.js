/**
 * card-tracker.js
 * 通用卡片追踪器初始模块（支持浏览器 localStorage 与纯内存模式）
 */

const STORAGE_KEY = 'card_tracker_items_v1';

/**
 * 卡片状态枚举
 * @readonly
 * @enum {string}
 */
export const CardStatus = Object.freeze({
  TODO: 'todo',
  IN_PROGRESS: 'in_progress',
  DONE: 'done',
  ARCHIVED: 'archived',
});

export class CardTracker {
  /**
   * @param {Object} [options]
   * @param {boolean} [options.persist=true] 是否持久化到 localStorage（仅浏览器环境有效）
   * @param {Array<Object>} [options.initialCards=[]] 初始卡片数据
   */
  constructor(options = {}) {
    const { persist = true, initialCards = [] } = options;
    this.persist = persist && typeof window !== 'undefined' && Boolean(window.localStorage);
    this.listeners = new Set();
    this.cards = this._load(initialCards);
  }

  /**
   * 订阅数据变更事件
   * @param {(cards: Array<Object>) => void} callback
   * @returns {() => void} 取消订阅函数
   */
  subscribe(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  _emit() {
    if (this.persist) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.cards));
    }
    const snapshot = this.getAll();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  _load(initialCards) {
    if (this.persist) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          // 忽略损坏的本地缓存，回退到初始数据
        }
      }
    }
    return Array.isArray(initialCards) ? initialCards.map((c) => this._normalize(c)) : [];
  }

  _generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  _normalize(input = {}) {
    const now = new Date().toISOString();
    const status = Object.values(CardStatus).includes(input.status)
      ? input.status
      : CardStatus.TODO;

    return {
      id: input.id || this._generateId(),
      title: String(input.title || '').trim(),
      description: String(input.description || '').trim(),
      status,
      tags: Array.isArray(input.tags) ? [...new Set(input.tags.map(String))] : [],
      priority: Number.isFinite(input.priority) ? input.priority : 0,
      dueDate: input.dueDate || null,
      meta: input.meta && typeof input.meta === 'object' ? { ...input.meta } : {},
      createdAt: input.createdAt || now,
      updatedAt: now,
    };
  }

  /**
   * 获取所有卡片（返回浅拷贝数组，防止外部误改内部引用）
   * @returns {Array<Object>}
   */
  getAll() {
    return this.cards.map((c) => ({ ...c, tags: [...c.tags], meta: { ...c.meta } }));
  }

  /**
   * 根据 ID 获取单张卡片
   * @param {string} id
   * @returns {Object|null}
   */
  getById(id) {
    const found = this.cards.find((c) => c.id === id);
    return found ? { ...found, tags: [...found.tags], meta: { ...found.meta } } : null;
  }

  /**
   * 创建新卡片
   * @param {Object} data
   * @returns {Object} 新建的卡片
   */
  create(data) {
    if (!data || !String(data.title || '').trim()) {
      throw new Error('卡片标题（title）不能为空');
    }
    const card = this._normalize(data);
    this.cards.unshift(card);
    this._emit();
    return this.getById(card.id);
  }

  /**
   * 更新已有卡片
   * @param {string} id
   * @param {Object} patch
   * @returns {Object|null} 更新后的卡片，未找到则返回 null
   */
  update(id, patch = {}) {
    const index = this.cards.findIndex((c) => c.id === id);
    if (index === -1) return null;

    const current = this.cards[index];
    const nextStatus =
      patch.status && Object.values(CardStatus).includes(patch.status)
        ? patch.status
        : current.status;

    const updated = {
      ...current,
      ...patch,
      id: current.id, // 禁止覆盖主键
      status: nextStatus,
      tags: Array.isArray(patch.tags) ? [...new Set(patch.tags.map(String))] : current.tags,
      meta: patch.meta ? { ...current.meta, ...patch.meta } : current.meta,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    };

    if (!String(updated.title || '').trim()) {
      throw new Error('卡片标题（title）不能为空');
    }

    this.cards[index] = updated;
    this._emit();
    return this.getById(id);
  }

  /**
   * 快捷更新卡片状态
   * @param {string} id
   * @param {string} status
   */
  setStatus(id, status) {
    if (!Object.values(CardStatus).includes(status)) {
      throw new Error(`无效的状态: ${status}`);
    }
    return this.update(id, { status });
  }

  /**
   * 删除卡片
   * @param {string} id
   * @returns {boolean} 是否删除成功
   */
  remove(id) {
    const prevLength = this.cards.length;
    this.cards = this.cards.filter((c) => c.id !== id);
    const removed = this.cards.length < prevLength;
    if (removed) {
      this._emit();
    }
    return removed;
  }

  /**
   * 按条件筛选卡片
   * @param {Object} [filter]
   * @param {string} [filter.status]
   * @param {string} [filter.tag]
   * @param {string} [filter.keyword] 匹配 title、description 或 tags
   * @returns {Array<Object>}
   */
  query({ status, tag, keyword } = {}) {
    const kw = keyword ? String(keyword).trim().toLowerCase() : '';

    return this.getAll().filter((card) => {
      if (status && card.status !== status) return false;
      if (tag && !card.tags.includes(tag)) return false;
      if (kw) {
        const hitTitle = card.title.toLowerCase().includes(kw);
        const hitDesc = card.description.toLowerCase().includes(kw);
        const hitTag = card.tags.some((t) => t.toLowerCase().includes(kw));
        if (!hitTitle && !hitDesc && !hitTag) return false;
      }
      return true;
    });
  }

  /**
   * 统计各状态卡片数量
   * @returns {Record<string, number>}
   */
  getStats() {
    const stats = {
      total: this.cards.length,
      [CardStatus.TODO]: 0,
      [CardStatus.IN_PROGRESS]: 0,
      [CardStatus.DONE]: 0,
      [CardStatus.ARCHIVED]: 0,
    };

    for (const card of this.cards) {
      stats[card.status] = (stats[card.status] || 0) + 1;
    }
    return stats;
  }

  /**
   * 清空所有卡片
   */
  clear() {
    this.cards = [];
    this._emit();
  }
}

export default CardTracker;
