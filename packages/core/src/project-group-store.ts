import { DatabaseSync } from 'node:sqlite'

// Membership found by a scan, kept in the same Antumi database as the rest of core. It is written
// only from real scan results, never invented: a folder that no longer holds a repository is
// pruned the next time it is scanned. Chats still carry their own `project_group_path`, this table
// is what lets the sidebar list a group's members again without rescanning on every launch.
export type StoredProjectGroupRepo = {
  path: string
  position: number
  depth: number
}

export class ProjectGroupStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(`CREATE TABLE IF NOT EXISTS project_group_repos (
      root_path TEXT NOT NULL,
      repo_path TEXT NOT NULL,
      position INTEGER NOT NULL,
      depth INTEGER NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (root_path, repo_path)
    )`)
  }

  // Replaces one root's membership as a whole, so a repository deleted from disk does not linger.
  replace(root: string, repos: readonly { path: string; depth: number }[], at = Date.now()): void {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM project_group_repos WHERE root_path = ?').run(root)
      const insert = this.db.prepare(
        'INSERT INTO project_group_repos (root_path, repo_path, position, depth, added_at) VALUES (?, ?, ?, ?, ?)'
      )
      repos.forEach((repo, position) => insert.run(root, repo.path, position, repo.depth, at))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  members(root: string): StoredProjectGroupRepo[] {
    return this.db
      .prepare('SELECT repo_path AS path, position, depth FROM project_group_repos WHERE root_path = ? ORDER BY position')
      .all(root)
      .map((row) => ({
        path: String(row.path),
        position: Number(row.position),
        depth: Number(row.depth)
      }))
  }

  close(): void {
    this.db.close()
  }
}
