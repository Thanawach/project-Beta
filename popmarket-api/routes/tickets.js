const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const authMiddleware = require('../middleware/auth');

const pool = mysql.createPool({
  host: 'localhost',
  user: 'root',
  password: '1234',
  database: 'popmarket',
  waitForConnections: true,
  connectionLimit: 10,
});

// ========== ส่ง ticket ใหม่ ==========
router.post('/', authMiddleware, async (req, res) => {
  const { title, description, category, priority } = req.body;
  if (!title) return res.status(400).json({ message: 'กรุณากรอกหัวข้อปัญหา' });
  try {
    const [result] = await pool.query(
      `INSERT INTO support_tickets (reporter_id, title, description, category, priority)
       VALUES (?, ?, ?, ?, ?)`,
      [req.user.id, title, description || null, category || 'other', priority || 'normal']
    );
    res.status(201).json({ message: 'ส่งเรื่องสำเร็จ ✅', ticketId: result.insertId });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดู tickets ของตัวเอง ==========
router.get('/my', authMiddleware, async (req, res) => {
  try {
    const [tickets] = await pool.query(
      `SELECT * FROM support_tickets WHERE reporter_id = ? ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;