const express = require('express');
const router = express.Router();
const pool = require('../db');
const authMiddleware = require('../middleware/auth');

// จองล็อค
router.post('/', authMiddleware, async (req, res) => {
  if (req.user.role !== 'vendor') {
    return res.status(403).json({ message: 'เฉพาะ vendor เท่านั้น' });
  }

  const { stall_id, book_date, note } = req.body;

  if (!stall_id || !book_date) {
    return res.status(400).json({ message: 'กรุณากรอก stall_id และ book_date' });
  }

  try {
    const [stalls] = await pool.query(
      'SELECT * FROM stalls WHERE id = ?', [stall_id]
    );
    if (stalls.length === 0) {
      return res.status(404).json({ message: 'ไม่พบล็อคนี้' });
    }

    const stall = stalls[0];

    const [existing] = await pool.query(
      `SELECT id FROM bookings 
       WHERE stall_id = ? AND book_date = ? 
       AND status NOT IN ('cancelled', 'expired')`,
      [stall_id, book_date]
    );
    if (existing.length > 0) {
      return res.status(409).json({ message: 'ล็อคนี้ถูกจองแล้วในวันที่เลือก' });
    }

    const price = Number(stall.price_per_day);
    const platformFee = price * 0.10;
    const totalPrice = price + platformFee;

    const [result] = await pool.query(
      `INSERT INTO bookings 
       (stall_id, vendor_id, book_date, total_price, platform_fee, status, note)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      [stall_id, req.user.id, book_date, totalPrice, platformFee, note || null]
    );

    res.status(201).json({
      message: 'จองสำเร็จ ✅ กรุณาชำระเงินภายใน 24 ชั่วโมง',
      bookingId: result.insertId,
      totalPrice,
      platformFee
    });

  } catch (err) {
    console.log('Booking error:', err);
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// 🟢 ดึงรายการตลาด/ล็อคที่จองแบบรายวัน (สถานะ confirmed) ของ Vendor คนนี้
router.get('/vendor/active-bookings', authMiddleware, async (req, res) => {
  if (req.user.role !== 'vendor') {
    return res.status(403).json({ message: 'เฉพาะ vendor เท่านั้น' });
  }
  try {
    const [bookings] = await pool.query(
      `SELECT b.id, b.book_date as end_date, b.status, 
              s.lock_number, s.zone, 
              m.name as market_name, m.id as market_id
       FROM bookings b
       JOIN stalls s ON b.stall_id = s.id
       JOIN markets m ON s.market_id = m.id
       WHERE b.vendor_id = ? AND b.status = 'confirmed'
       ORDER BY b.book_date DESC`,
      [req.user.id]
    );
    res.json(bookings);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ดูประวัติการจองของตัวเอง
router.get('/my', authMiddleware, async (req, res) => {
  try {
    const [bookings] = await pool.query(
      'SELECT * FROM bookings WHERE vendor_id = ? ORDER BY created_at DESC',
      [req.user.id]
    );
    res.json(bookings);
  } catch (err) {
    console.log('Bookings/my error:', err);
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ดูรายละเอียดการจอง
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const [bookings] = await pool.query(
      'SELECT * FROM bookings WHERE id = ?',
      [req.params.id]
    );
    if (bookings.length === 0) {
      return res.status(404).json({ message: 'ไม่พบการจองนี้' });
    }
    res.json(bookings[0]);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// 🟢 ลบ/ยกเลิกการจองพื้นที่
router.delete('/:id', authMiddleware, async (req, res) => {
  if (req.user.role !== 'vendor') {
    return res.status(403).json({ message: 'เฉพาะ vendor เท่านั้น' });
  }
  
  try {
    const bookingId = req.params.id;
    
    const [bookings] = await pool.query(
      `SELECT * FROM bookings WHERE id = ? AND vendor_id = ?`, 
      [bookingId, req.user.id]
    );

    if (bookings.length === 0) {
      return res.status(404).json({ message: 'ไม่พบข้อมูลการจองนี้' });
    }

    if (bookings[0].status !== 'pending') {
      return res.status(400).json({ message: 'สามารถลบได้เฉพาะสถานะ pending เท่านั้น' });
    }

    await pool.query('DELETE FROM payments WHERE booking_id = ?', [bookingId]);
    await pool.query('DELETE FROM bookings WHERE id = ?', [bookingId]);

    res.json({ message: 'ยกเลิกการจองสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;