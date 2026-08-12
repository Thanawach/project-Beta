const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const authMiddleware = require('../middleware/auth');
const { sendNotification } = require('./notifications');

const pool = mysql.createPool({
  host: 'localhost',
  user: 'root',
  password: '1234',
  database: 'popmarket',
  waitForConnections: true,
  connectionLimit: 10,
});


// ========== อัปโหลดสลิป (vendor) ==========
router.post('/', authMiddleware, async (req, res) => {
  if (req.user.role !== 'vendor') {
    return res.status(403).json({ message: 'เฉพาะ vendor เท่านั้น' });
  }

  const { booking_id, amount, method, slip_url } = req.body;

  if (!booking_id || !amount || !method || !slip_url) {
    return res.status(400).json({ message: 'กรุณากรอกข้อมูลให้ครบ' });
  }

  try {
    const [bookings] = await pool.query(
      'SELECT * FROM bookings WHERE id = ? AND vendor_id = ?',
      [booking_id, req.user.id]
    );
    if (bookings.length === 0) {
      return res.status(404).json({ message: 'ไม่พบการจองนี้' });
    }

    const [existing] = await pool.query(
      'SELECT id FROM payments WHERE booking_id = ?', [booking_id]
    );
    if (existing.length > 0) {
      return res.status(409).json({ message: 'มีการชำระเงินแล้ว' });
    }

    const [result] = await pool.query(
      `INSERT INTO payments (booking_id, amount, method, slip_url, status)
       VALUES (?, ?, ?, ?, 'pending')`,
      [booking_id, amount, method, slip_url]
    );

    res.status(201).json({
      message: 'อัปโหลดสลิปสำเร็จ ✅ รอ organizer ยืนยัน',
      paymentId: result.insertId
    });

  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูร้านค้าที่ paid ของตลาด (public) — กรองตามวันจองจริง b.book_date ==========
router.get('/market/:marketId/vendors', async (req, res) => {
  try {
    const [vendors] = await pool.query(
      `SELECT p.*, b.book_date,
              s.lock_number, s.zone,
              u.name AS vendor_name,
              vp.id AS vendor_profile_id,
              vp.user_id AS vendor_user_id,
              vp.logo_url,
              vp.shop_name,
              vp.description,
              vp.category
       FROM payments p
       JOIN bookings b ON p.booking_id = b.id
       JOIN stalls s ON b.stall_id = s.id
       JOIN users u ON b.vendor_id = u.id
       LEFT JOIN vendor_profiles vp ON vp.user_id = b.vendor_id
       WHERE s.market_id = ? 
       AND p.status = 'paid'
       AND b.book_date >= CURDATE() -- 🟢 กรองเฉพาะวันจองที่เป็นวันนี้หรืออนาคตเท่านั้น (ซ่อนของเก่าที่หมดอายุแล้ว)
       ORDER BY p.paid_at DESC`,
      [req.params.marketId]
    );
    res.json(vendors);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูรายการชำระเงินทั้งหมดของตลาด (organizer) พร้อม JOIN vendor_profiles ==========
router.get('/market/:marketId', authMiddleware, async (req, res) => {
  if (req.user.role !== 'organizer' && req.user.role !== 'admin') {
    return res.status(403).json({ message: 'สิทธิ์ไม่เพียงพอ' });
  }
  try {
    const [payments] = await pool.query(
      `SELECT p.*, b.book_date, b.total_price,
              s.lock_number, s.zone,
              u.id AS user_id,
              u.name AS vendor_name,
              COALESCE(vp.shop_name, u.name) AS shop_name,
              COALESCE(vp.category, 'ทั่วไป') AS category,
              COALESCE(vp.description, 'ไม่มีคำอธิบาย') AS description,
              vp.logo_url
       FROM payments p
       JOIN bookings b ON p.booking_id = b.id
       JOIN stalls s ON b.stall_id = s.id
       JOIN markets m ON s.market_id = m.id
       JOIN users u ON b.vendor_id = u.id
       LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
       WHERE m.id = ? AND m.organizer_id = ?
       ORDER BY p.created_at DESC`,
      [req.params.marketId, req.user.id]
    );
    res.json(payments);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ยืนยันการชำระเงิน (organizer) ==========
router.put('/:id/verify', authMiddleware, async (req, res) => {
  if (req.user.role !== 'organizer' && req.user.role !== 'admin') {
    return res.status(403).json({ message: 'สิทธิ์ไม่เพียงพอ' });
  }

  const { action } = req.body;

  if (!action || !['approve', 'reject'].includes(action)) {
    return res.status(400).json({ message: 'action ต้องเป็น approve หรือ reject' });
  }

  try {
    const [payments] = await pool.query(
      'SELECT * FROM payments WHERE id = ?', [req.params.id]
    );
    if (payments.length === 0) {
      return res.status(404).json({ message: 'ไม่พบการชำระเงินนี้' });
    }

    const newPaymentStatus = action === 'approve' ? 'paid' : 'rejected';
    const newBookingStatus = action === 'approve' ? 'confirmed' : 'pending';

    await pool.query(
      `UPDATE payments SET status = ?, verified_by = ?, paid_at = NOW() WHERE id = ?`,
      [newPaymentStatus, req.user.id, req.params.id]
    );

    await pool.query(
      'UPDATE bookings SET status = ? WHERE id = ?',
      [newBookingStatus, payments[0].booking_id]
    );

    // ✅ ส่ง notification
    try {
      const io = req.app.get('io');
      if (action === 'approve') {
        const [bookings] = await pool.query(
          'SELECT vendor_id FROM bookings WHERE id = ?', [payments[0].booking_id]
        );
        if (bookings.length > 0) {
          await sendNotification(
            io, bookings[0].vendor_id,
            '✅ ยืนยันการชำระเงินแล้ว',
            'การจองของคุณได้รับการยืนยันเรียบร้อย',
            'payment', '/vendor'
          );
        }
      }
    } catch (notifErr) { console.log('Notif error:', notifErr.message); }

    res.json({
      message: action === 'approve' ? 'ยืนยันสำเร็จ ✅' : 'ปฏิเสธ ❌'
    });

  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});


module.exports = router;