// Comptes des employes (identifiant + mot de passe) stockes dans la base SQLite.
// Les mots de passe ne sont jamais conserves en clair: seul un hachage scrypt est enregistre.
'use strict';

const crypto = require('crypto');

const MIN_PASSWORD_LENGTH = 8;
const ROLES = ['admin', 'super_admin'];

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  const expected = Buffer.from(hash || '', 'hex');
  const actual = crypto.scryptSync(password, salt || '', 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// Compare un compte inexistant a ce hachage pour ne pas reveler quels identifiants existent.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

class AccountError extends Error {}

function createAccountStore(db) {
  db.exec(
    [
      'CREATE TABLE IF NOT EXISTS users (',
      '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
      '  username TEXT NOT NULL UNIQUE,',
      '  displayName TEXT NOT NULL,',
      '  passwordHash TEXT NOT NULL,',
      "  role TEXT NOT NULL DEFAULT 'admin',",
      '  active INTEGER NOT NULL DEFAULT 1,',
      '  createdAt TEXT NOT NULL',
      ');'
    ].join('\n')
  );

  const toPublic = (row) => ({
    id: Number(row.id),
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    active: Boolean(row.active),
    createdAt: row.createdAt
  });
  const findById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

  function checkPassword(password) {
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
      throw new AccountError(`Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caracteres.`);
    }
  }

  function checkRole(role) {
    if (!ROLES.includes(role)) throw new AccountError('Role invalide.');
  }

  return {
    list: () => db.prepare('SELECT * FROM users ORDER BY active DESC, displayName').all().map(toPublic),

    create({ username, displayName, password, role }) {
      const login = username.toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(login)) {
        throw new AccountError('Identifiant invalide: 3 a 30 lettres sans accent, chiffres, point ou tiret.');
      }
      if (!displayName || displayName.length > 80) throw new AccountError('Le nom de l employe est obligatoire.');
      checkRole(role);
      checkPassword(password);
      if (db.prepare('SELECT id FROM users WHERE username = ?').get(login)) {
        throw new AccountError('Cet identifiant existe deja.');
      }
      const result = db
        .prepare('INSERT INTO users (username, displayName, passwordHash, role, active, createdAt) VALUES (?, ?, ?, ?, 1, ?)')
        .run(login, displayName, hashPassword(password), role, new Date().toISOString());
      return toPublic(findById(result.lastInsertRowid));
    },

    update(id, { active, role, password }) {
      const current = findById(id);
      if (!current) return null;
      if (role !== undefined) checkRole(role);
      if (password !== undefined) checkPassword(password);
      db.prepare('UPDATE users SET active = ?, role = ?, passwordHash = ? WHERE id = ?').run(
        active === undefined ? current.active : active ? 1 : 0,
        role === undefined ? current.role : role,
        password === undefined ? current.passwordHash : hashPassword(password),
        id
      );
      return toPublic(findById(id));
    },

    authenticate(username, password) {
      const row = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username.toLowerCase());
      const valid = verifyPassword(password, row ? row.passwordHash : DUMMY_HASH);
      return row && valid ? toPublic(row) : null;
    }
  };
}

module.exports = { AccountError, createAccountStore };
