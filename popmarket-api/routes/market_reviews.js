// routes/marketReviews.js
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

// ========== 1. ดูรีวิวทั้งหมดของตลาดนั้นๆ (GET /market-reviews/market/:marketId) ==========
router.get('/market/:marketId', async (req, res) => {
  try {
    const [reviews] = await pool.query(
      `SELECT mr.*, u.name AS reviewer_name
       FROM market_reviews mr
       JOIN users u ON mr.reviewer_id = u.id
       WHERE mr.market_id = ?
       ORDER BY mr.created_at DESC`,
      [req.params.marketId]
    );
    res.json(reviews);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== 2. เขียนรีวิวตลาดใหม่ (POST /market-reviews) ==========
router.post('/', authMiddleware, async (req, res) => {
  const { market_id, rating, comment } = req.body;
  const reviewer_id = req.user.id;

  if (!market_id || !rating) {
    return res.status(400).json({ message: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }

  try {
    // เช็คว่าเคยรีวิวตลาดนี้ไปแล้วหรือยัง (1 คนรีวิวได้ 1 ครั้งต่อ 1 ตลาด)
    const [existing] = await pool.query(
      'SELECT id FROM market_reviews WHERE market_id = ? AND reviewer_id = ?',
      [market_id, reviewer_id]
    );

    if (existing.length > 0) {
      return res.status(409).json({ message: 'คุณเคยรีวิวตลาดนี้ไปแล้ว ⚠️' });
    }

    // บันทึกลงตาราง market_reviews ที่เพิ่งสร้างใหม่
    await pool.query(
      `INSERT INTO market_reviews (market_id, reviewer_id, rating, comment)
       VALUES (?, ?, ?, ?)`,
      [market_id, reviewer_id, rating, comment || null]
    );

    res.status(201).json({ message: 'บันทึกรีวิวตลาดสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;