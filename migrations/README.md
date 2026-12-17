# D1 迁移脚本（A-06）

按序号顺序执行，**已执行过的迁移不要重复跑**（SQLite 的 `ADD COLUMN` 不幂等）。
新建库直接执行 `../schema.sql`（已包含全部最新表结构，含 `schema_migrations`）。

| 序号 | 文件 | 内容 | 说明 |
|---|---|---|---|
| 0001 | `0001_media_v2.sql` | 媒体中心 v2：回收站/审核/拍摄时间/指纹等列、索引、`guest_devices` 表 | 仅老库需要；若某列已存在会报 `duplicate column name`，忽略该句继续其余语句 |
| 0002 | `0002_media_source.sql` | `media.source`（guest/admin）+ 历史数据回填 | 同上；列已存在时仍要执行回填 `UPDATE` |

## 执行方式（无 wrangler 时用 `npx wrangler@4`）

```bash
npx wrangler@4 d1 execute wedding-journal --file=./migrations/0001_media_v2.sql
npx wrangler@4 d1 execute wedding-journal --file=./migrations/0002_media_source.sql
```

## 版本记录表

每条迁移执行成功后，把序号写入 `schema_migrations`（表已建在 `schema.sql`）：

```sql
INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('0002_media_source', strftime('%s','now'));
```

查看已执行版本：

```bash
npx wrangler@4 d1 execute wedding-journal --command "SELECT * FROM schema_migrations ORDER BY version"
```

## 新增迁移约定

1. 文件名 `NNNN_简短说明.sql`（四位序号递增，不要改已发布的文件名）；
2. 只做增量变更（`ALTER TABLE` / `CREATE INDEX` / 数据回填），不要改 `schema.sql` 已发布的列语义；
3. 同步更新 `schema.sql`（新库可直接建出最终结构）与本 README 的表格；
4. 涉及线上数据回填的迁移必须先在本地 `node:sqlite` 用旧结构库演练一遍。
