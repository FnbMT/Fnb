import { handleCors } from './_cors.js';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { adminDb } from './_firebaseAdmin.js';
import { hashPassword, encryptAes } from './_crypto.js';

const INITIAL_TABLES = [
  { name: 'Bàn 1', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 2', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 3', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 4', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 5', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 6', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 7', status: 'empty', currentOrder: [], orders: [], groupId: null },
  { name: 'Bàn 8', status: 'empty', currentOrder: [], orders: [], groupId: null }
];

export default async function handler(req: any, res: any) {
  if (handleCors(req, res)) return;
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { storeName, storeCode, phone, password } = req.body || {};

  if (!storeName || !storeCode || !phone || !password) {
    return res.status(400).json({ error: 'Vui lòng điền đầy đủ Tên quán, Mã quán, Số điện thoại và Mật khẩu' });
  }

  const cleanStoreName = String(storeName).trim();
  const cleanStoreCode = String(storeCode).toLowerCase().trim();
  const cleanPhone = String(phone).trim();
  const cleanPassword = String(password).trim();

  if (cleanStoreCode.includes(' ') || cleanStoreCode.length < 3) {
    return res.status(400).json({ error: 'Mã cửa hàng phải viết liền không dấu và ít nhất 3 ký tự' });
  }

  if (cleanPhone.length < 9) {
    return res.status(400).json({ error: 'Số điện thoại không hợp lệ' });
  }

  try {
    // 1. Kiểm tra mã cửa hàng trùng lặp
    const existingStoreQuery = await adminDb.collection('stores')
      .where('code', '==', cleanStoreCode)
      .limit(1)
      .get();

    if (!existingStoreQuery.empty) {
      return res.status(400).json({ error: 'Mã cửa hàng này đã được đăng ký. Vui lòng chọn mã khác.' });
    }

    // 2. Kiểm tra số điện thoại đã được dùng đăng ký admin quán khác chưa
    const existingPhoneQuery = await adminDb.collection('users')
      .where('username', '==', cleanPhone)
      .where('role', '==', 'admin')
      .limit(1)
      .get();

    if (!existingPhoneQuery.empty) {
      return res.status(400).json({ error: 'Số điện thoại này đã được dùng để đăng ký một cửa hàng khác.' });
    }

    // 3. Lấy thời gian dùng thử (mặc định 14 ngày)
    let trialDays = 14;
    try {
      const pkgDoc = await adminDb.collection('packages').doc('trial').get();
      if (pkgDoc.exists && pkgDoc.data()?.trialDays) {
        trialDays = Number(pkgDoc.data()?.trialDays) || 14;
      }
    } catch (e) {}

    const trialEndDate = new Date();
    trialEndDate.setDate(trialEndDate.getDate() + trialDays);

    // 4. Tạo document cửa hàng
    let storeId: string | null = null;
    let adminUserId: string | null = null;

    try {
      const storeRef = await adminDb.collection('stores').add({
        name: cleanStoreName,
        code: cleanStoreCode,
        phone: cleanPhone,
        subscription: {
          status: 'trial',
          trialEndDate: trialEndDate.toISOString(),
          packageId: 'trial'
        },
        credentialStorageVersion: 1,
        migrationStatus: { menu: 'completed' },
        userSummary: { employeeCount: 0, adminLastLogin: '', staffLogins: {}, needsSync: false, syncedAt: new Date().toISOString() },
        createdAt: new Date().toISOString()
      });
      storeId = storeRef.id;

      // 5. Tạo tài khoản Admin chủ quán (Tuyệt đối KHÔNG lưu mật khẩu rõ)
      const adminUserRef = await adminDb.collection('users').add({
        username: cleanPhone,
        name: 'Quản trị viên',
        role: 'admin',
        storeId: storeId,
        phone: cleanPhone,
        tokenVersion: 1,
        createdAt: new Date().toISOString()
      });
      adminUserId = adminUserRef.id;

      // 6. Lưu mật khẩu đã mã hóa AES-256 và băm scrypt vào vùng tối mật user_secrets (tuyệt đối không lưu bản sao ra bảng system công khai)
      const passwordHash = hashPassword(cleanPassword);
      const encryptedPassword = encryptAes(cleanPassword);

      await adminDb.collection('user_secrets').doc(adminUserId).set({
        userId: adminUserId,
        storeId: storeId,
        role: 'admin',
        passwordHash,
        encryptedPassword,
        tokenVersion: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });

      // 7. Khởi tạo dữ liệu cơ bản cho quán (Sơ đồ bàn & Cài đặt mặc định; KHÔNG tạo nhóm món và món ăn mẫu)
      const batch = adminDb.batch();

      // Tables
      for (const table of INITIAL_TABLES) {
        const docRef = adminDb.collection('tables').doc();
        batch.set(docRef, { ...table, storeId });
      }

      // Settings mặc định: Tắt KDS, VAT 0%, cỡ chữ hóa đơn & bếp LỚN ('large'), không tạo nhóm món mẫu
      const settingsDocRef = adminDb.collection('settings').doc();
      batch.set(settingsDocRef, {
        storeId,
        storeName: cleanStoreName,
        address: '',
        phone: cleanPhone,
        logo: '',
        adminUsername: cleanPhone,
        kitchenEnabled: false,
        kitchenBellEnabled: true,
        vatPercent: 0,
        kitchenBillTemplate: 'Mẫu bill bếp mặc định',
        paymentBillTemplate: 'Mẫu bill thanh toán mặc định',
        kitchenTemplate: {
          showTime: true,
          showStaffName: true,
          showStoreAddress: false,
          showStorePhone: false,
          showLogo: false,
          showNote: true,
          showCustomerInfo: false,
          fontSize: 'large'
        },
        paymentTemplate: {
          showTime: true,
          showStaffName: true,
          showStoreAddress: true,
          showStorePhone: true,
          showLogo: true,
          showNote: true,
          showCustomerInfo: true,
          fontSize: 'large'
        },
        menuCategories: ['Tất cả'],
        inventoryCategories: ['Nguyên liệu', 'Đồ uống', 'Khác'],
        cashCategories: ['Bán hàng', 'Tiền điện', 'Tiền nước', 'Tiền mặt bằng', 'Nhập hàng', 'Lương nhân viên', 'Khác'],
        customerTypes: [
          { id: '1', name: 'Khách lẻ', discountPercent: 0 },
          { id: '2', name: 'Thành viên Đồng', discountPercent: 5 },
          { id: '3', name: 'Thành viên Bạc', discountPercent: 10 },
          { id: '4', name: 'Thành viên Vàng', discountPercent: 15 }
        ],
        outOfStockAddOnIds: []
      });

      await batch.commit();

      return res.status(200).json({
        success: true,
        storeId,
        userId: adminUserId,
        message: 'Đăng ký cửa hàng thành công'
      });
    } catch (stepErr: any) {
      console.error("[Register Store] Lỗi trong quá trình tạo cửa hàng, tiến hành rollback toàn diện:", stepErr);
      // Rollback hủy quán và user vừa tạo nếu có bất kỳ bước nào lỗi
      if (adminUserId) {
        try { await adminDb.collection('user_secrets').doc(adminUserId).delete(); } catch (_) {}
        try { await adminDb.collection('users').doc(adminUserId).delete(); } catch (_) {}
      }
      if (storeId) {
        try { await adminDb.collection('stores').doc(storeId).delete(); } catch (_) {}
      }

      const isPerm = stepErr?.code === 7 || stepErr?.code === 'permission-denied' || String(stepErr?.message || '').includes('PERMISSION_DENIED') || String(stepErr?.message || '').includes('permissions');
      if (isPerm) {
        return res.status(500).json({
          error: 'Lỗi phân quyền Firestore: Firebase Rules đang chặn quyền ghi collection "users". Vui lòng mở Firebase Console -> Firestore Database -> Rules và cập nhật để cho phép ghi users.',
          permissionDenied: true
        });
      }

      return res.status(500).json({
        error: 'Lỗi máy chủ khi tạo cửa hàng: ' + (stepErr?.message || stepErr)
      });
    }

  } catch (error: any) {
    console.error("Register store error:", error);
    return res.status(500).json({ error: 'Lỗi máy chủ khi đăng ký cửa hàng: ' + (error?.message || error) });
  }
}
