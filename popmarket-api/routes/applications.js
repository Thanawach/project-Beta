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

// ========== ยื่นคำขอสมัคร organizer ==========
router.post('/', authMiddleware, async (req, res) => {
  const { business_name, business_type, description, phone, line_id, experience } = req.body;

  if (!business_name) {
    return res.status(400).json({ message: 'กรุณากรอกชื่อธุรกิจ' });
  }

  try {
    // เช็คว่าเคยยื่นไปแล้วหรือยัง
    const [existing] = await pool.query(
      `SELECT * FROM organizer_applications WHERE user_id = ? AND status = 'pending'`,
      [req.user.id]
    );
    if (existing.length > 0) {
      return res.status(400).json({ message: 'คุณมีคำขอที่รอพิจารณาอยู่แล้ว' });
    }

    // เช็คว่าเป็น organizer อยู่แล้วหรือเปล่า
    const [users] = await pool.query(`SELECT role FROM users WHERE id = ?`, [req.user.id]);
    if (users[0]?.role === 'organizer') {
      return res.status(400).json({ message: 'คุณเป็น Organizer อยู่แล้ว' });
    }

    const [result] = await pool.query(
      `INSERT INTO organizer_applications 
        (user_id, business_name, business_type, description, phone, line_id, experience)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.user.id, business_name, business_type || null,
       description || null, phone || null, line_id || null, experience || null]
    );

    res.status(201).json({
      message: 'ส่งคำขอสำเร็จ ✅ รอ admin พิจารณา',
      applicationId: result.insertId,
    });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูสถานะคำขอของตัวเอง ==========
router.get('/my', authMiddleware, async (req, res) => {
  try {
    const [apps] = await pool.query(
      `SELECT * FROM organizer_applications WHERE user_id = ? ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json(apps);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;