const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const pool = mysql.createPool({
  host: 'localhost',
  user: 'root',
  password: '1234',  // ← ตรงนี้
  database: 'popmarket',
  waitForConnections: true,
  connectionLimit: 10,
});

// ========== REGISTER ==========
router.post('/register', async (req, res) => {
  console.log('register body:', req.body); 
  const { name, email, phone, password, role } = req.body;

  if (!name || !email || !password || !role) {
    return res.status(400).json({ message: 'กรุณากรอกข้อมูลให้ครบ' });
  }

  const allowedRoles = ['shopper', 'vendor', 'organizer', 'admin', 'pending_organizer', 'pending_vendor'];
  if (!allowedRoles.includes(role)) {
    return res.status(400).json({ message: 'role ไม่ถูกต้อง' });
  }

  try {
    const [existing] = await pool.query(
      'SELECT id FROM users WHERE email = ?', [email]
    );
    if (existing.length > 0) {
      return res.status(409).json({ message: 'อีเมลนี้มีผู้ใช้แล้ว' });
    }

    const hash = await bcrypt.hash(password, 10);

    const [result] = await pool.query(
      'INSERT INTO users (name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?)',
      [name, email, phone || null, hash, role]
    );

    // 🟢 แก้ไขตรงนี้: เพิ่มฟิลด์ให้ครบถ้วนตรงกับที่ส่งมาจากหน้า Register.jsx
    if (role === 'vendor' || role === 'pending_vendor') {
      await pool.query(
        `INSERT INTO vendor_profiles (user_id, shop_name, category, logo_url, line_id, instagram, owner_name, description) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          result.insertId, 
          req.body.shop_name || name,
          req.body.category || null,
          req.body.logo_url || null,
          req.body.line_id || null,
          req.body.instagram || null,
          req.body.owner_name || null,
          req.body.description || null
        ]
      );
    }

    res.status(201).json({ 
      message: 'สมัครสมาชิกสำเร็จ ✅',
      userId: result.insertId 
    });

  } catch (err) {
    console.error('REGISTER ERROR:', err.message);
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== LOGIN ==========
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: 'กรุณากรอก email และ password' });
  }

  try {
    const [users] = await pool.query(
      'SELECT * FROM users WHERE email = ?', [email]
    );
    if (users.length === 0) {
      return res.status(401).json({ message: 'ไม่พบผู้ใช้นี้' });
    }

    const user = users[0];

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ message: 'รหัสผ่านไม่ถูกต้อง' });
    }

    const token = jwt.sign(
      { id: user.id, role: user.role },
      'popmarket_secret_key_2026',
      { expiresIn: '7d' }
    );

    res.json({
  token,
  user: {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,  // ✅ ต้องมีบรรทัดนี้
  }
});

  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== UPDATE PROFILE ==========
// ✅ แยกข้อมูลเป็น 3 กลุ่ม ทั้งหมดอัปเดตแบบ partial (ส่งมาแค่ฟิลด์ที่ต้องการเปลี่ยนได้):
//    1) users: name, phone, avatar_url
//    2) users (organizer): bank_name, bank_account, bank_account_name, promptpay_qr
//    3) vendor_profiles: logo_url, shop_name, description, category
router.put('/profile', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'ไม่มี token' });

  try {
    const decoded = jwt.verify(token, 'popmarket_secret_key_2026');
    const {
      name, phone, avatar_url,                            // ข้อมูลส่วนตัว → users
      bank_name, bank_account, bank_account_name, promptpay_qr, // ข้อมูลรับเงิน (organizer) → users
      logo_url, shop_name, description, category,         // ข้อมูลร้านค้า (vendor) → vendor_profiles
    } = req.body;

    // --- อัปเดต users (เฉพาะฟิลด์ที่ส่งมา) ---
    const userFields = [];
    const userValues = [];
    if (name !== undefined)               { userFields.push('name = ?');               userValues.push(name); }
    if (phone !== undefined)              { userFields.push('phone = ?');              userValues.push(phone); }
    if (avatar_url !== undefined)         { userFields.push('avatar_url = ?');         userValues.push(avatar_url); }
    if (bank_name !== undefined)          { userFields.push('bank_name = ?');          userValues.push(bank_name); }
    if (bank_account !== undefined)       { userFields.push('bank_account = ?');       userValues.push(bank_account); }
    if (bank_account_name !== undefined)  { userFields.push('bank_account_name = ?');  userValues.push(bank_account_name); }
    if (promptpay_qr !== undefined)       { userFields.push('promptpay_qr = ?');       userValues.push(promptpay_qr); }

    if (userFields.length > 0) {
      userValues.push(decoded.id);
      await pool.query(
        `UPDATE users SET ${userFields.join(', ')} WHERE id = ?`,
        userValues
      );
    }

    // --- อัปเดต vendor_profiles (เฉพาะถ้ามีการส่งฟิลด์ร้านค้ามา) ---
    const hasShopFields = [logo_url, shop_name, description, category]
      .some(v => v !== undefined);

    if (hasShopFields) {
      await pool.query(
        `INSERT INTO vendor_profiles (user_id, shop_name, logo_url, description, category)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           logo_url = COALESCE(?, logo_url),
           shop_name = COALESCE(?, shop_name),
           description = COALESCE(?, description),
           category = COALESCE(?, category)`,
        [decoded.id, shop_name || null, logo_url || null, description || null, category || null,
         logo_url || null, shop_name || null, description || null, category || null]
      );
    }

    res.json({ message: 'อัปเดตสำเร็จ ✅' });
  } catch (err) {
    console.error('Profile update error:', err.message);
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

// ========== GET PROFILE ==========
router.get('/profile', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'ไม่มี token' });

  try {
    const decoded = jwt.verify(token, 'popmarket_secret_key_2026');
    const [rows] = await pool.query(
      `SELECT u.name, u.phone, u.email, u.avatar_url,
              u.bank_name, u.bank_account, u.bank_account_name, u.promptpay_qr,
              vp.logo_url,
              vp.logo_url AS shop_logo_url,
              vp.shop_name, vp.description, vp.category
       FROM users u
       LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
       WHERE u.id = ?`,
      [decoded.id]
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: 'เกิดข้อผิดพลาด', error: err.message });
  }
});

module.exports = router;