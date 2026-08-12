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

// ==========================================
// 1. แก้ไขบล็อก ดูรีวิวของร้านค้า (GET /vendor/:vendorProfileId)
// ==========================================
router.get('/vendor/:vendorProfileId', async (req, res) => {
  try {
    // 🔍 แปลงจาก User ID หรือ Profile ID ให้เป็น Profile ID จริงก่อน
    const [profiles] = await pool.query(
      'SELECT id FROM vendor_profiles WHERE user_id = ? OR id = ?',
      [req.params.vendorProfileId, req.params.vendorProfileId]
    );

    if (profiles.length === 0) {
      return res.json({ reviews: [], avg_rating: "0.0", total: 0 });
    }

    const realProfileId = profiles[0].id;

    const [reviews] = await pool.query(
      `SELECT r.*, u.name AS reviewer_name
       FROM reviews r
       JOIN users u ON r.reviewer_id = u.id
       WHERE r.vendor_profile_id = ?
       ORDER BY r.created_at DESC`,
      [realProfileId]
    );

    const [avg] = await pool.query(
      `SELECT AVG(rating) AS avg_rating, COUNT(*) AS total
       FROM reviews WHERE vendor_profile_id = ?`,
      [realProfileId]
    );

    res.json({
      reviews,
      avg_rating: Number(avg[0].avg_rating || 0).toFixed(1),
      total: avg[0].total,
    });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});


// ==========================================
// 2. แก้ไขบล็อก เขียนรีวิว (POST /) ให้รองรับ Double Check
// ==========================================
router.post('/', authMiddleware, async (req, res) => {
  const { vendor_profile_id, rating, comment } = req.body; 
  const reviewer_id = req.user.id;

  if (!vendor_profile_id || !rating) {
    return res.status(400).json({ message: 'กรุณากรอกข้อมูลให้ครบ' });
  }
  if (rating < 1 || rating > 5) {
    return res.status(400).json({ message: 'คะแนนต้องอยู่ระหว่าง 1-5' });
  }

  try {
    // 🔍 เช็คทั้งจาก user_id และ id ของโปรไฟล์เพื่อหาจุดลงล็อกที่แท้จริง
    const [profiles] = await pool.query(
      'SELECT id FROM vendor_profiles WHERE user_id = ? OR id = ?',
      [vendor_profile_id, vendor_profile_id]
    );

    if (profiles.length === 0) {
      return res.status(404).json({ message: 'ไม่พบโปรไฟล์ร้านค้านี้ในระบบ' });
    }

    const realProfileId = profiles[0].id;

    // ตรวจสอบว่าเคยรีวิวร้านนี้ไปแล้วหรือยัง
    const [existing] = await pool.query(
      'SELECT id FROM reviews WHERE vendor_profile_id = ? AND reviewer_id = ?',
      [realProfileId, reviewer_id]
    );
    if (existing.length > 0) {
      return res.status(409).json({ message: 'คุณเคยรีวิวร้านนี้แล้ว' });
    }

    // บันทึกลงตาราง reviews
    await pool.query(
      `INSERT INTO reviews (vendor_profile_id, reviewer_id, rating, comment)
       VALUES (?, ?, ?, ?)`,
      [realProfileId, reviewer_id, rating, comment || null]
    );

    res.status(201).json({ message: 'รีวิวสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// แก้ไขรีวิว
router.put('/:id', authMiddleware, async (req, res) => {
  const { rating, comment } = req.body;
  try {
    await pool.query(
      'UPDATE reviews SET rating = ?, comment = ? WHERE id = ? AND reviewer_id = ?',
      [rating, comment, req.params.id, req.user.id]
    );
    res.json({ message: 'แก้ไขรีวิวสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ลบรีวิว
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM reviews WHERE id = ? AND reviewer_id = ?',
      [req.params.id, req.user.id]
    );
    res.json({ message: 'ลบรีวิวสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;