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

// ========== ✅ ปิดตลาดอัตโนมัติเมื่อหมดเวลา (end_date ผ่านไปแล้ว) ==========
const autoCloseExpiredMarkets = async () => {
  try {
    await pool.query(
      `UPDATE markets 
       SET status = 'closed' 
       WHERE end_date < CURDATE() 
       AND status NOT IN ('closed', 'suspended', 'pending')`
    );
  } catch (err) {
    console.error('autoCloseExpiredMarkets error:', err);
  }
};

// ========== 🟢 ดึงรายชื่อผู้ขายที่จองล็อคในตลาดนี้ พร้อมโปรไฟล์ร้านค้า (JOIN ครบถ้วน) ==========
router.get('/:marketId/vendors-registry', authMiddleware, async (req, res) => {
  try {
    const [vendors] = await pool.query(
      `SELECT DISTINCT 
              u.id AS user_id, 
              u.name AS vendor_name, 
              u.email, 
              u.phone,
              COALESCE(vp.shop_name, u.name) AS shop_name,
              COALESCE(vp.category, 'ทั่วไป') AS category,
              COALESCE(vp.description, 'ไม่มีคำอธิบาย') AS description,
              vp.logo_url
       FROM bookings b
       JOIN stalls s ON b.stall_id = s.id
       JOIN users u ON b.vendor_id = u.id
       LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
       WHERE s.market_id = ? AND b.status NOT IN ('cancelled', 'expired')`,
      [req.params.marketId]
    );

    res.json(vendors);
  } catch (err) {
    console.error('vendors-registry error:', err);
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูตลาดทั้งหมด (ทุกคนดูได้ + แปลงประเภทตัวเลข) ==========
router.get('/', async (req, res) => {
  try {
    await autoCloseExpiredMarkets();
    const [rows] = await pool.query(
      `SELECT 
        m.*, 
        u.name AS organizer_name,
        COALESCE(AVG(mr.rating), 0) AS avg_rating,
        COUNT(mr.id) AS review_count
        FROM markets m 
        JOIN users u ON m.organizer_id = u.id
        LEFT JOIN market_reviews mr ON mr.market_id = m.id
        GROUP BY m.id, u.id
        ORDER BY m.created_at DESC`
    );

    const markets = rows.map(m => ({
      ...m,
      avg_rating: Number(m.avg_rating),
      review_count: Number(m.review_count)
    }));

    res.json(markets);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูตลาด featured หน้าแรก (+ แปลงประเภทตัวเลข) ==========
router.get('/featured', async (req, res) => {
  try {
    await autoCloseExpiredMarkets();
    const [rows] = await pool.query(
      `SELECT 
        m.*, 
        u.name AS organizer_name,
        COALESCE(AVG(mr.rating), 0) AS avg_rating,
        COUNT(mr.id) AS review_count
        FROM markets m 
        JOIN users u ON m.organizer_id = u.id
        LEFT JOIN market_reviews mr ON mr.market_id = m.id
        WHERE m.is_featured = true AND m.status = 'active'
        GROUP BY m.id, u.id
        ORDER BY m.created_at DESC`
    );

    const markets = rows.map(m => ({
      ...m,
      avg_rating: Number(m.avg_rating),
      review_count: Number(m.review_count)
    }));

    res.json(markets);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูตลาดตาม id ==========
router.get('/:id', async (req, res) => {
  try {
    await autoCloseExpiredMarkets();
    const [markets] = await pool.query(
      `SELECT 
        m.*, 
        u.name AS organizer_name,
        u.bank_name, u.bank_account, u.bank_account_name, u.promptpay_qr,
        COALESCE(AVG(mr.rating), 0) AS avg_rating,
        COUNT(mr.id) AS review_count
        FROM markets m 
        JOIN users u ON m.organizer_id = u.id
        LEFT JOIN market_reviews mr ON mr.market_id = m.id
        WHERE m.id = ?
        GROUP BY m.id, u.id`,
      [req.params.id]
    );
    if (markets.length === 0) {
      return res.status(404).json({ message: 'ไม่พบตลาดนี้' });
    }

    const [stalls] = await pool.query(
      'SELECT * FROM stalls WHERE market_id = ? AND is_active = true',
      [req.params.id]
    );

    const marketData = {
      ...markets[0],
      avg_rating: Number(markets[0].avg_rating),
      review_count: Number(markets[0].review_count),
      stalls
    };

    res.json(marketData);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== สร้างตลาด ==========
router.post('/', authMiddleware, async (req, res) => {
  if (req.user.role !== 'organizer' && req.user.role !== 'admin') {
    return res.status(403).json({ message: 'สิทธิ์ไม่เพียงพอ' });
  }

  const { name, description, start_date, end_date, 
          open_time, close_time, address, province, lat, lng,
          cover_url, layout_url, parking_info, parking_url, has_parking, has_restroom } = req.body; 

  if (!name || !start_date || !end_date) {
    return res.status(400).json({ message: 'กรุณากรอกชื่อตลาดและวันที่' });
  }

  try {
    const [result] = await pool.query(
      `INSERT INTO markets 
          (organizer_id, name, description, start_date, end_date, 
           open_time, close_time, address, province, lat, lng, cover_url, layout_url, has_parking, has_restroom, status) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`, 
      [
        req.user.id, name, description || null, start_date, end_date,
        open_time || null, close_time || null, address || null, 
        province || null, lat || null, lng || null,
        cover_url || null, layout_url || null,
        has_parking || 0, has_restroom || 0
      ]
    );

    res.status(201).json({ 
      message: 'สร้างตลาดสำเร็จ ✅ รอ admin อนุมัติ',
      marketId: result.insertId 
    });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== แก้ไขตลาด (เจ้าของตลาดเท่านั้น) ==========
router.put('/:id', authMiddleware, async (req, res) => {
  try {
    const [markets] = await pool.query(
      'SELECT * FROM markets WHERE id = ?', [req.params.id]
    );
    if (markets.length === 0) {
      return res.status(404).json({ message: 'ไม่พบตลาดนี้' });
    }
    if (markets[0].organizer_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'ไม่ใช่เจ้าของตลาดนี้' });
    }

    const {
      name, description, start_date, end_date,
      open_time, close_time, address, province,
      lat, lng, status, is_featured,
      cover_url, layout_url, has_parking, parking_info, parking_url,
      has_restroom
    } = req.body;

    await pool.query(
      `UPDATE markets SET
         name = ?,
         description = ?,
         start_date = ?,
         end_date = ?,
         open_time = ?,
         close_time = ?,
         address = ?,
         province = ?,
         lat = ?,
         lng = ?,
         status = ?,
         is_featured = ?,
         cover_url = ?,
         layout_url = ?,   
         has_parking = ?,
         parking_info = COALESCE(?, parking_info),
         parking_url  = COALESCE(?, parking_url),
         has_restroom = ?
       WHERE id = ?`,
      [
        name || markets[0].name,
        description ?? markets[0].description,
        start_date || markets[0].start_date,
        end_date || markets[0].end_date,
        open_time ?? markets[0].open_time,
        close_time ?? markets[0].close_time,
        address ?? markets[0].address,
        province ?? markets[0].province,
        lat ?? markets[0].lat,
        lng ?? markets[0].lng,
        status || markets[0].status,
        is_featured !== undefined ? is_featured : markets[0].is_featured,
        cover_url ?? markets[0].cover_url,
        layout_url ?? markets[0].layout_url,
        has_parking ?? markets[0].has_parking,
        parking_info || null, 
        parking_url  || null, 
        has_restroom ?? markets[0].has_restroom,
        req.params.id
      ]
    );

    res.json({ message: 'แก้ไขตลาดสำเร็จ ✅' });
  } catch (err) {
    console.error('PUT error:', err.message);
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ลบตลาด ==========
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const [markets] = await pool.query(
      'SELECT * FROM markets WHERE id = ?', [req.params.id]
    );
    if (markets.length === 0) {
      return res.status(404).json({ message: 'ไม่พบตลาดนี้' });
    }
    if (markets[0].organizer_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'ไม่ใช่เจ้าของตลาดนี้' });
    }

    await pool.query('DELETE FROM markets WHERE id = ?', [req.params.id]);
    res.json({ message: 'ลบตลาดสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== เพิ่มล็อคในตลาด ==========
router.post('/:id/stalls', authMiddleware, async (req, res) => {
  try {
    const [markets] = await pool.query(
      'SELECT * FROM markets WHERE id = ?', [req.params.id]
    );
    if (markets.length === 0) {
      return res.status(404).json({ message: 'ไม่พบตลาดนี้' });
    }
    if (markets[0].organizer_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'ไม่ใช่เจ้าของตลาดนี้' });
    }

    const { lock_number, zone, size_sqm, price_per_day } = req.body;

    if (!lock_number || !price_per_day) {
      return res.status(400).json({ message: 'กรุณากรอกหมายเลขล็อคและราคา' });
    }

    const [result] = await pool.query(
      `INSERT INTO stalls (market_id, lock_number, zone, size_sqm, price_per_day)
       VALUES (?, ?, ?, ?, ?)`,
      [req.params.id, lock_number, zone || null, size_sqm || null, price_per_day]
    );

    res.status(201).json({ 
      message: 'เพิ่มล็อคสำเร็จ ✅',
      stallId: result.insertId 
    });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดูล็อคว่างของตลาดตามวันที่ ==========
router.get('/:id/stalls/available', async (req, res) => {
  const { date } = req.query; 

  if (!date) {
    return res.status(400).json({ message: 'กรุณาระบุวันที่ ?date=YYYY-MM-DD' });
  }

  try {
    const [stalls] = await pool.query(
      `SELECT s.* FROM stalls s
       WHERE s.market_id = ?
       AND s.is_active = true
       AND s.id NOT IN (
         SELECT stall_id FROM bookings 
         WHERE book_date = ? 
         AND status NOT IN ('cancelled', 'expired')
       )`,
      [req.params.id, date]
    );

    res.json({ date, available_stalls: stalls });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;