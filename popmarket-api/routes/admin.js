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

// อนุญาตเฉพาะ admin
const adminOnly = (req, res, next) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'สิทธิ์ไม่เพียงพอ' });
  }
  next();
};

// ========== ดึงผู้ใช้งานทั้งหมด ==========
router.get('/users', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [users] = await pool.query(
      `SELECT * FROM users WHERE role NOT LIKE 'pending_%' ORDER BY created_at DESC`
    );
    const safeUsers = users.map(({ password, ...rest }) => rest);
    res.json(safeUsers);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ระงับ / เปิดใช้งานผู้ใช้ ==========
router.put('/users/:id/toggle-suspend', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [users] = await pool.query('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (users.length === 0) {
      return res.status(404).json({ message: 'ไม่พบผู้ใช้นี้' });
    }
    if (users[0].role === 'admin') {
      return res.status(403).json({ message: 'ไม่สามารถระงับ admin ได้' });
    }

    const newStatus = users[0].is_suspended ? 0 : 1;
    await pool.query('UPDATE users SET is_suspended = ? WHERE id = ?', [newStatus, req.params.id]);

    res.json({
      message: newStatus ? 'ระงับผู้ใช้แล้ว ✅' : 'เปิดใช้งานผู้ใช้อีกครั้งแล้ว ✅',
      is_suspended: newStatus,
    });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดึง bookings ทั้งหมด ==========
router.get('/bookings', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [bookings] = await pool.query(`
      SELECT 
        b.id, b.book_date, b.status as booking_status, b.note,
        b.created_at,
        u.name as vendor_name, u.email as vendor_email,
        s.lock_number, s.zone, s.price_per_day,
        m.name as market_name, m.province,
        p.amount, p.status as payment_status, p.method, p.slip_url
      FROM bookings b
      JOIN users u ON b.vendor_id = u.id
      JOIN stalls s ON b.stall_id = s.id
      JOIN markets m ON s.market_id = m.id
      LEFT JOIN payments p ON p.booking_id = b.id
      ORDER BY b.created_at DESC
    `);
    res.json(bookings);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== รายงานสถิติ ==========
router.get('/stats', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [[{ total_markets }]] = await pool.query(`SELECT COUNT(*) as total_markets FROM markets`);
    const [[{ total_users }]] = await pool.query(`SELECT COUNT(*) as total_users FROM users`);
    const [[{ total_bookings }]] = await pool.query(`SELECT COUNT(*) as total_bookings FROM bookings`);
    const [[{ total_revenue }]] = await pool.query(`SELECT COALESCE(SUM(amount),0) as total_revenue FROM payments WHERE status='paid'`);
    const [[{ platform_cut }]] = await pool.query(`SELECT COALESCE(SUM(amount)*0.1,0) as platform_cut FROM payments WHERE status='paid'`);

    const [revenueByMarket] = await pool.query(`
      SELECT m.name, m.id,
        COALESCE(SUM(CASE WHEN p.status='paid' THEN p.amount ELSE 0 END), 0) as revenue,
        COUNT(DISTINCT b.id) as booking_count
      FROM markets m
      LEFT JOIN stalls s ON s.market_id = m.id
      LEFT JOIN bookings b ON b.stall_id = s.id
      LEFT JOIN payments p ON p.booking_id = b.id
      GROUP BY m.id, m.name
      ORDER BY revenue DESC
    `);

    const [usersByRole] = await pool.query(`
      SELECT role, COUNT(*) as count FROM users GROUP BY role
    `);

    res.json({
      total_markets, total_users, total_bookings,
      total_revenue, platform_cut,
      revenueByMarket, usersByRole,
    });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดึง tickets ทั้งหมด (admin) ==========
router.get('/tickets', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [tickets] = await pool.query(`
      SELECT t.*, u.name as user_name, u.email as user_email, u.role as user_role
      FROM support_tickets t
      JOIN users u ON t.reporter_id = u.id
      ORDER BY 
        FIELD(t.status, 'open', 'in_progress', 'resolved'),
        FIELD(t.priority, 'urgent', 'normal', 'low'),
        t.created_at DESC
    `);
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== อัปเดต ticket status + admin_note + แจ้งเตือนผู้ส่งเรื่อง ==========
router.put('/tickets/:id', authMiddleware, adminOnly, async (req, res) => {
  const { status, admin_note } = req.body;
  try {
    const [ticketRows] = await pool.query(
      'SELECT reporter_id, title FROM support_tickets WHERE id = ?',
      [req.params.id]
    );
    if (ticketRows.length === 0) {
      return res.status(404).json({ message: 'ไม่พบ ticket นี้' });
    }
    const ticket = ticketRows[0];

    await pool.query(
      `UPDATE support_tickets SET status = ?, admin_note = ? WHERE id = ?`,
      [status, admin_note || null, req.params.id]
    );

    const notifTitle = status === 'resolved'
      ? '✅ ปัญหาของคุณได้รับการแก้ไขแล้ว'
      : '🔔 มีการอัปเดตสถานะการแจ้งปัญหา';
    const notifMessage = admin_note
      ? `เรื่อง "${ticket.title}" — Admin ตอบกลับว่า: ${admin_note}`
      : `เรื่อง "${ticket.title}" ของคุณถูกอัปเดตสถานะเป็น ${status}`;

    const io = req.app.get('io');
    if (io) {
      io.to(`user_${ticket.reporter_id}`).emit('notification', {
        title: notifTitle,
        message: notifMessage,
        type: 'system',
      });
    }

    await pool.query(
      `INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, 'ticket')`,
      [ticket.reporter_id, notifTitle, notifMessage]
    );

    res.json({ message: 'อัปเดตสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ลบ ticket ==========
router.delete('/tickets/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    await pool.query('DELETE FROM support_tickets WHERE id = ?', [req.params.id]);
    res.json({ message: 'ลบ ticket สำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดึง Organizer ทั้งหมด ==========
router.get('/applications', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [apps] = await pool.query(`
      SELECT a.*, u.name as user_name, u.email as user_email, u.role as current_role
      FROM organizer_applications a
      JOIN users u ON a.user_id = u.id
      ORDER BY 
        FIELD(a.status, 'pending', 'approved', 'rejected'),
        a.created_at DESC
    `);
    res.json(apps);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== อนุมัติ/ปฏิเสธคำขอ Organizer ==========
router.put('/applications/:id', authMiddleware, adminOnly, async (req, res) => {
  const { action, admin_note } = req.body;
  try {
    const [apps] = await pool.query(
      `SELECT * FROM organizer_applications WHERE id = ?`, [req.params.id]
    );
    if (apps.length === 0) return res.status(404).json({ message: 'ไม่พบคำขอนี้' });
    const app = apps[0];

    if (action === 'approve') {
      await pool.query('UPDATE users SET role = "organizer" WHERE id = ?', [app.user_id]);
      await pool.query(
        `UPDATE organizer_applications SET status = 'approved', admin_note = ? WHERE id = ?`,
        [admin_note || null, req.params.id]
      );

      const io = req.app.get('io');
      if (io) io.to(`user_${app.user_id}`).emit('notification', {
        title: '🎉 ใบสมัครได้รับการอนุมัติ!',
        message: 'คุณสามารถเริ่มสร้างตลาดได้แล้ว กรุณา login ใหม่',
        link: '/organizer',
        type: 'system',
      });
      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type, link) VALUES (?, ?, ?, 'system', ?)`,
        [app.user_id, '🎉 ใบสมัครได้รับการอนุมัติ!', 'คุณสามารถเริ่มสร้างตลาดได้แล้ว กรุณา login ใหม่', '/organizer']
      );

    } else if (action === 'reject') {
      await pool.query(
        `UPDATE organizer_applications SET status = 'rejected', admin_note = ? WHERE id = ?`,
        [admin_note || null, req.params.id]
      );

      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, 'system')`,
        [app.user_id, '❌ ใบสมัครถูกปฏิเสธ', admin_note || 'กรุณาติดต่อ admin เพื่อข้อมูลเพิ่มเติม']
      );
    }

    res.json({ message: action === 'approve' ? 'อนุมัติสำเร็จ ✅' : 'ปฏิเสธแล้ว ❌' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== 🟢 เพิ่ม API ดึงข้อมูลโปรไฟล์ Vendor รายคน (สำหรับ Admin Modal) ==========
router.get('/vendors/profile/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [vendors] = await pool.query(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.created_at,
              COALESCE(vp.shop_name, u.name) AS shop_name,
              COALESCE(vp.category, 'ทั่วไป') AS category,
              COALESCE(vp.description, 'ไม่มีคำอธิบาย') AS description,
              vp.logo_url,
              vp.line_id, vp.instagram, vp.owner_name
       FROM users u
       LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
       WHERE u.id = ?`,
      [req.params.id]
    );

    if (vendors.length === 0) {
      return res.status(404).json({ message: 'ไม่พบข้อมูลผู้ขายนี้' });
    }

    res.json(vendors[0]);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดึงข้อมูล Vendor สาธารณะ (ทั้งหมด) ==========
router.get('/vendors/public', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);

    const [vendors] = await pool.query(`
      SELECT 
        u.id, u.name, u.phone, u.created_at,
        vp.shop_name, vp.category, vp.description, vp.logo_url,
        COALESCE(AVG(r.rating), 0) AS avg_rating,
        COUNT(DISTINCT r.id) AS review_count,
        COUNT(DISTINCT b.id) as total_bookings,
        COUNT(DISTINCT p.id) as paid_bookings,
        GROUP_CONCAT(DISTINCT m.name ORDER BY m.name SEPARATOR ', ') as markets_joined,
        (
          SELECT vc.is_open 
          FROM vendor_checkins vc 
          WHERE vc.vendor_id = u.id AND vc.checkin_date = ? 
          ORDER BY vc.id DESC LIMIT 1
        ) as today_is_open
      FROM users u
      LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
      LEFT JOIN reviews r ON r.vendor_profile_id = vp.id 
      LEFT JOIN bookings b ON b.vendor_id = u.id
      LEFT JOIN payments p ON p.booking_id = b.id AND p.status = 'paid'
      LEFT JOIN stalls s ON b.stall_id = s.id
      LEFT JOIN markets m ON s.market_id = m.id
      WHERE u.role = 'vendor'
      GROUP BY u.id, vp.shop_name, vp.category, vp.description, vp.logo_url, u.name, u.phone, u.created_at
      ORDER BY paid_bookings DESC, u.created_at DESC
    `, [today]);
    
    const formattedVendors = vendors.map(v => ({
      ...v,
      avg_rating: Number(v.avg_rating),
      review_count: Number(v.review_count),
      today_is_open: v.today_is_open !== null ? v.today_is_open : 1
    }));

    res.json(formattedVendors);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== ดึงข้อมูล Vendor คนเดียว ==========
router.get('/vendors/public/:id', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);

    const [vendors] = await pool.query(`
      SELECT 
        u.id, u.name, u.phone, u.email, u.created_at,
        vp.shop_name, vp.category, vp.description, vp.logo_url,
        COUNT(DISTINCT b.id) as total_bookings,
        COUNT(DISTINCT p.id) as paid_bookings,
        GROUP_CONCAT(DISTINCT m.name ORDER BY m.name SEPARATOR ', ') as markets_joined
      FROM users u
      LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
      LEFT JOIN bookings b ON b.vendor_id = u.id
      LEFT JOIN payments p ON p.booking_id = b.id AND p.status = 'paid'
      LEFT JOIN stalls s ON b.stall_id = s.id
      LEFT JOIN markets m ON s.market_id = m.id
      WHERE u.id = ? AND u.role = 'vendor'
      GROUP BY u.id, vp.id
    `, [req.params.id]);

    if (vendors.length === 0) return res.status(404).json({ message: 'ไม่พบร้านค้า' });

    const [checkins] = await pool.query(`
      SELECT is_open FROM vendor_checkins 
      WHERE vendor_id = ? AND checkin_date = ? 
      ORDER BY id DESC LIMIT 1
    `, [req.params.id, today]);

    const todayIsOpen = checkins.length > 0 ? checkins[0].is_open : 1;

    const [history] = await pool.query(`
      SELECT DISTINCT m.id, m.name, m.province, m.start_date, m.end_date,
             s.lock_number, s.zone, b.book_date, p.status as payment_status
      FROM bookings b
      JOIN stalls s ON b.stall_id = s.id
      JOIN markets m ON s.market_id = m.id
      LEFT JOIN payments p ON p.booking_id = b.id
      WHERE b.vendor_id = ? AND p.status = 'paid'
      ORDER BY b.book_date DESC
    `, [req.params.id]);

    const [reviews] = await pool.query(`
      SELECT r.*, u.name as reviewer_name
      FROM reviews r
      JOIN users u ON r.reviewer_id = u.id
      WHERE r.vendor_profile_id = (SELECT id FROM vendor_profiles WHERE user_id = ?)
      ORDER BY r.created_at DESC
    `, [req.params.id]);

    const [[avgData]] = await pool.query(`
      SELECT AVG(rating) as avg_rating, COUNT(*) as total
      FROM reviews
      WHERE vendor_profile_id = (SELECT id FROM vendor_profiles WHERE user_id = ?)
    `, [req.params.id]);

    res.json({
      ...vendors[0],
      today_is_open: todayIsOpen,
      market_history: history,
      reviews,
      avg_rating: Number(avgData.avg_rating || 0).toFixed(1),
      review_count: avgData.total,
    });
  } catch (err) { 
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message }); 
  }
});

router.post('/fees/notify', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT u.id, u.name, m.name as market_name, COALESCE(SUM(p.amount), 0) as total_paid
      FROM users u
      JOIN markets m ON m.organizer_id = u.id
      JOIN stalls s ON s.market_id = m.id
      JOIN bookings b ON b.stall_id = s.id
      JOIN payments p ON p.booking_id = b.id AND p.status = 'paid'
      WHERE u.role = 'organizer'
      GROUP BY u.id, m.id
      HAVING total_paid > 0
    `);

    const groupedData = rows.reduce((acc, row) => {
      if (!acc[row.id]) {
        acc[row.id] = { id: row.id, name: row.name, totalFee: 0, markets: [] };
      }
      acc[row.id].totalFee += Number(row.total_paid) * 0.1;
      acc[row.id].markets.push(row.market_name);
      return acc;
    }, {});

    const io = req.app.get('io');

    for (const orgId in groupedData) {
      const org = groupedData[orgId];
      const message = `คุณมียอด Platform Fee 10% จากตลาด (${org.markets.join(', ')}) รวมเป็นเงิน ฿${org.totalFee.toLocaleString()}`;

      if (io) io.to(`user_${orgId}`).emit('notification', { 
        title: '💰 สรุปค่าธรรมเนียม Platform Fee', 
        message: message,
        link: '/organizer/fees', 
        type: 'system',
      });

      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type, link) VALUES (?, ?, ?, 'system', ?)`,
        [org.id, '💰 สรุปค่าธรรมเนียม Platform Fee', message, '/organizer/fees']
      );
    }

    res.json({ message: `ส่งแจ้งเตือนสรุปยอดไปยัง ${Object.keys(groupedData).length} รายการแล้ว ✅` });
  } catch (err) { res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message }); }
});

router.get('/settings', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT `key`, `value` FROM platform_settings');
    const settings = {};
    rows.forEach(r => { settings[r.key] = r.value; });
    res.json(settings);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.put('/settings', authMiddleware, adminOnly, async (req, res) => {
  const { platform_fee_percent, bank_name, bank_account, bank_account_name, promptpay_qr } = req.body;
  try {
    const updates = [
      ['platform_fee_percent', platform_fee_percent ?? 10],
      ['bank_name', bank_name ?? ''],
      ['bank_account', bank_account ?? ''],
      ['bank_account_name', bank_account_name ?? ''],
      ['promptpay_qr', promptpay_qr ?? ''],
    ];
    for (const [key, value] of updates) {
      await pool.query(
        'INSERT INTO platform_settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = ?',
        [key, value, value]
      );
    }
    res.json({ message: 'บันทึกสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.get('/fee-payments', authMiddleware, async (req, res) => {
  try {
    let rows;
    if (req.user.role === 'admin') {
      [rows] = await pool.query(`
        SELECT fp.*, u.name as organizer_name, m.name as market_name
        FROM fee_payments fp
        JOIN users u ON fp.organizer_id = u.id
        JOIN markets m ON fp.market_id = m.id
        ORDER BY fp.created_at DESC
      `);
    } else {
      [rows] = await pool.query(`
        SELECT fp.*, u.name as organizer_name, m.name as market_name
        FROM fee_payments fp
        JOIN users u ON fp.organizer_id = u.id
        JOIN markets m ON fp.market_id = m.id
        WHERE fp.organizer_id = ?
        ORDER BY fp.created_at DESC
      `, [req.user.id]);
    }
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.post('/fee-payments', authMiddleware, async (req, res) => {
  const { market_id, amount, slip_url, period } = req.body;
  try {
    const [result] = await pool.query(
      `INSERT INTO fee_payments (market_id, organizer_id, amount, slip_url, period)
       VALUES (?, ?, ?, ?, ?)`,
      [market_id, req.user.id, amount, slip_url, period || null]
    );
    res.status(201).json({ message: 'ส่งหลักฐานสำเร็จ ✅', id: result.insertId });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.put('/fee-payments/:id/verify', authMiddleware, adminOnly, async (req, res) => {
  try {
    await pool.query(
      'UPDATE fee_payments SET status = "paid" WHERE id = ?',
      [req.params.id]
    );
    res.json({ message: 'ยืนยันสำเร็จ ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.get('/settings/public', authMiddleware, async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT `key`, `value` FROM platform_settings WHERE `key` IN ('bank_name','bank_account','bank_account_name','promptpay_qr')"
    );
    const settings = {};
    rows.forEach(r => { settings[r.key] = r.value; });
    res.json(settings);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.get('/vendors/public/:id/posts', async (req, res) => {
  try {
    const [posts] = await pool.query(
      `SELECT * FROM shop_posts WHERE vendor_id = ? ORDER BY created_at DESC`,
      [req.params.id]
    );
    res.json(posts);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.get('/pending-vendors', authMiddleware, adminOnly, async (req, res) => {
  try {
    const [users] = await pool.query(
      `SELECT u.id, u.name, u.email, u.phone, u.created_at, 
              vp.shop_name, vp.category, vp.logo_url, 
              vp.line_id, vp.instagram, vp.owner_name 
       FROM users u
       LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
       WHERE u.role = 'pending_vendor'
       ORDER BY u.created_at DESC`
    );
    res.json(users);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.put('/pending-vendors/:id', authMiddleware, adminOnly, async (req, res) => {
  const { action } = req.body;
  try {
    const newRole = action === 'approve' ? 'vendor' : 'shopper';
    await pool.query('UPDATE users SET role = ? WHERE id = ?', [newRole, req.params.id]);
    if (action === 'approve') {
      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type, link) VALUES (?, ?, ?, 'system', ?)`,
        [req.params.id, '🎉 ได้รับการอนุมัติเป็นผู้ค้า!', 'คุณสามารถเริ่มจองล็อคได้แล้ว กรุณา login ใหม่', '/vendor']
      );
    }
    res.json({ message: action === 'approve' ? 'อนุมัติสำเร็จ ✅' : 'ปฏิเสธแล้ว ❌' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

router.delete('/users/:id', authMiddleware, adminOnly, async (req, res) => {
  const userId = req.params.id;

  if (Number(userId) === Number(req.user.id)) {
    return res.status(403).json({ message: 'ไม่สามารถลบบัญชี Admin ที่กำลังใช้งานอยู่ได้' });
  }

  try {
    await pool.query('DELETE FROM vendor_profiles WHERE user_id = ?', [userId]);
    await pool.query('DELETE FROM organizer_applications WHERE user_id = ?', [userId]);
    await pool.query('DELETE FROM notifications WHERE user_id = ?', [userId]);
    await pool.query('DELETE FROM support_tickets WHERE reporter_id = ?', [userId]);
    await pool.query('DELETE FROM reviews WHERE reviewer_id = ?', [userId]);
    await pool.query('DELETE FROM bookings WHERE vendor_id = ?', [userId]);

    const [result] = await pool.query('DELETE FROM users WHERE id = ?', [userId]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'ไม่พบผู้ใช้งานนี้' });
    }

    res.json({ message: 'ลบผู้ใช้และข้อมูลที่เกี่ยวข้องเรียบร้อยแล้ว ✅' });
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาดในการลบผู้ใช้', error: err.message });
  }
});

module.exports = router;