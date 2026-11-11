'use client';

import { useMemo } from 'react';
import YAML from 'yaml';

interface BaseView {
  name?: string;
  type?: string;
  order?: string[];
  sort?: Array<{ property?: string; direction?: string }>;
  filters?: string;
}

interface BaseFile {
  filters?: unknown;
  properties?: Record<string, { displayName?: string }>;
  views?: BaseView[];
}

// Bases 文件是 YAML：这里展示它包含哪些视图、列和排序，表格本身在 Obsidian 中查看
export function DatabaseView({ content }: { content?: string }) {
  const base = useMemo<BaseFile | undefined>(() => {
    if (!content) return undefined;
    try {
      const parsed: unknown = YAML.parse(content);
      return parsed && typeof parsed === 'object' ? parsed as BaseFile : undefined;
    } catch {
      return undefined;
    }
  }, [content]);

  if (!content) {
    return (
      <div className="structured-empty">
        <strong>暂无 Bases 数据库</strong>
        <span>在设置中开启 Bases 数据库后，导入论文时会生成或更新它。</span>
      </div>
    );
  }

  const views = Array.isArray(base?.views) ? base.views : [];
  if (!base || views.length === 0) {
    return <pre className="database-raw">{content}</pre>;
  }

  const label = (property: string) => base.properties?.[property]?.displayName ?? property;

  return (
    <div className="database-view">
      <p className="database-intro">
        这是汇总所有论文的 Obsidian Bases 数据库。下面是它包含的视图，表格内容请在 Obsidian 中打开查看。
      </p>
      {typeof base.filters === 'string' ? (
        <div className="database-filter">
          <span>收录条件</span>
          <code>{base.filters}</code>
        </div>
      ) : null}
      {views.map((view, index) => (
        <section className="database-card" key={`${view.name ?? 'view'}-${index}`}>
          <header>
            <strong>{view.name ?? `视图 ${index + 1}`}</strong>
            <span>{view.type === 'table' ? '表格视图' : view.type ?? '视图'}</span>
          </header>
          <div className="database-columns">
            {(view.order ?? []).map((property) => <span key={property}>{label(property)}</span>)}
          </div>
          {view.sort?.length ? (
            <p>
              排序：{view.sort.map((item) => `${label(item.property ?? '')} ${item.direction === 'ASC' ? '升序' : '降序'}`).join('，')}
            </p>
          ) : null}
          {view.filters ? <p>筛选：<code>{view.filters}</code></p> : null}
        </section>
      ))}
    </div>
  );
}
