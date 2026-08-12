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

// ดู notification ของตัวเอง
router.get('/', authMiddleware, async (req, res) => {
  try {
    const [notifs] = await pool.query(
      `SELECT * FROM notifications 
       WHERE user_id = ? 
       ORDER BY created_at DESC 
       LIMIT 20`,
      [req.user.id]
    );
    res.json(notifs);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// อ่านแล้ว (mark as read)
router.put('/:id/read', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'UPDATE notifications SET is_read = TRUE WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    res.json({ message: 'อ่านแล้ว ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// อ่านทั้งหมด
router.put('/read-all', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'UPDATE notifications SET is_read = TRUE WHERE user_id = ?',
      [req.user.id]
    );
    res.json({ message: 'อ่านทั้งหมดแล้ว ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ฟังก์ชัน helper ส่ง notification
const sendNotification = async (io, userId, title, message, type = 'system', link = null) => {
  try {
    const [result] = await pool.query(
      `INSERT INTO notifications (user_id, title, message, type, link)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, title, message, type, link]
    );

    // ส่ง realtime ผ่าน socket
    if (io) {
      io.to(`user_${userId}`).emit('notification', {
        id: result.insertId,
        title,
        message,
        type,
        link,
        is_read: false,
        created_at: new Date(),
      });
    }
  } catch (err) {
    console.log('Notification error:', err);
  }
};

module.exports = { router, sendNotification };