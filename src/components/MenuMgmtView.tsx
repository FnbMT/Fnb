import React, { useState, useRef, useMemo } from 'react';
import { UtensilsCrossed, Plus, Edit2, Trash2, Search, Image as ImageIcon, Check, X, Layers, ListPlus, Info, Download, Upload, ChevronLeft, ChevronRight, ArrowUp, ArrowDown, ChevronDown, Filter, Loader2 } from 'lucide-react';
import { MenuItem, CATEGORIES, MenuItemType, RecipeItem, AddOnItem } from '../types';
import { cn } from '../lib/utils';
import { CurrencyInput } from './CurrencyInput';
import { QuantityInput } from './QuantityInput';
import * as XLSX from 'xlsx';
import { getMenuItemImage } from '../utils/foodImageHelper';

const parseExcelNumber = (val: any): number => {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const str = String(val).trim();
  if (!str) return 0;
  if (str.includes('.') && str.includes(',')) {
    if (str.indexOf('.') < str.indexOf(',')) {
      return parseFloat(str.replace(/\./g, '').replace(',', '.')) || 0;
    } else {
      return parseFloat(str.replace(/,/g, '')) || 0;
    }
  }
  if (str.includes(',')) {
    return parseFloat(str.replace(',', '.')) || 0;
  }
  return parseFloat(str) || 0;
};

export const MenuMgmtView = ({ 
  menu, 
  onAddItem, 
  onDeleteItem, 
  onUpdateItem, 
  categories,
  inventoryCategories,
  onAddCategory, 
  onDeleteCategory, 
  onRenameCategory,
  onUpdateCategories,
  onAddInventoryCategory,
  onDeleteInventoryCategory,
  onRenameInventoryCategory,
  onUpdateInventoryCategories,
  onSyncImportCategories
}: { 
  menu: MenuItem[], 
  onAddItem: (item: MenuItem) => Promise<void> | void,
  onDeleteItem: (id: string) => void,
  onUpdateItem: (item: MenuItem) => Promise<void> | void,
  categories: string[],
  inventoryCategories: string[],
  onAddCategory: (cat: string) => void,
  onDeleteCategory: (cat: string) => void,
  onRenameCategory?: (oldName: string, newName: string) => void,
  onUpdateCategories?: (cats: string[]) => Promise<void> | void,
  onAddInventoryCategory: (cat: string) => void,
  onDeleteInventoryCategory: (cat: string) => void,
  onRenameInventoryCategory?: (oldName: string, newName: string) => void,
  onUpdateInventoryCategories?: (cats: string[]) => Promise<void> | void,
  onSyncImportCategories?: (menuCats?: string[], invCats?: string[]) => Promise<void> | void
}) => {
  const [activeCategory, setActiveCategory] = useState('Tất cả');
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [activeTab, setActiveTab] = useState<'general' | 'recipe' | 'addons'>('general');
  const [showAddCat, setShowAddCat] = useState(false);
  const [newCat, setNewCat] = useState('');
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState('');
  const [editingCategoryError, setEditingCategoryError] = useState('');
  const [isQuickUpdate, setIsQuickUpdate] = useState(false);
  const [quickPrices, setQuickPrices] = useState<Record<string, number>>({});
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number; phase?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSaveRenameCategory = () => {
    if (!editingCategory) return;
    const trimmed = editingCategoryName.trim();
    if (!trimmed) {
      setEditingCategoryError('Tên nhóm món không được để trống');
      return;
    }
    if (trimmed.toLowerCase() === 'tất cả') {
      setEditingCategoryError('Tên nhóm không được đặt là "Tất cả"');
      return;
    }
    const isDuplicate = categories.some(c => c.toLowerCase() === trimmed.toLowerCase() && c.toLowerCase() !== editingCategory.toLowerCase());
    if (isDuplicate) {
      setEditingCategoryError(`Nhóm món "${trimmed}" đã tồn tại. Vui lòng chọn tên khác.`);
      return;
    }

    if (onRenameCategory) {
      onRenameCategory(editingCategory, trimmed);
    }
    if (activeCategory === editingCategory) {
      setActiveCategory(trimmed);
    }
    setEditingCategory(null);
    setEditingCategoryName('');
    setEditingCategoryError('');
  };

  const moveCategory = (index: number, direction: 'left' | 'right') => {
    if (!onUpdateCategories) return;
    const newCats = [...categories];
    if (direction === 'left' && index > 1) { // Skip 'Tất cả' at index 0
      [newCats[index - 1], newCats[index]] = [newCats[index], newCats[index - 1]];
    } else if (direction === 'right' && index < newCats.length - 1 && index > 0) {
      [newCats[index + 1], newCats[index]] = [newCats[index], newCats[index + 1]];
    }
    onUpdateCategories(newCats);
  };

  const moveMenuItem = (index: number, direction: 'left' | 'right') => {
    const item = filtered[index];
    const otherIndex = direction === 'left' ? index - 1 : index + 1;
    const otherItem = filtered[otherIndex];
    
    if (!otherItem) return;

    // Ensure they have a display order to swap
    const currentOrder = item.displayOrder ?? index;
    const targetOrder = otherItem.displayOrder ?? otherIndex;

    // If they somehow have the same order, nudge one
    const finalItemOrder = currentOrder === targetOrder ? targetOrder + (direction === 'left' ? -1 : 1) : targetOrder;
    const finalOtherOrder = currentOrder;

    onUpdateItem({...item, displayOrder: finalItemOrder});
    onUpdateItem({...otherItem, displayOrder: finalOtherOrder});
  };

  const handleExport = () => {
    // 1. Phân loại 2 phần rõ rệt: Món bán (Thực đơn) và Nguyên liệu (Kho hàng)
    const sellingItems = menu.filter(item => !item.isInventory && item.type !== 'goods' && item.category !== 'Nguyên liệu');
    const inventoryItems = menu.filter(item => item.isInventory || item.type === 'goods' || item.category === 'Nguyên liệu');

    // Món bán: Bán cho khách tại bàn, có giá bán, thuộc các nhóm đồ ăn/đồ uống
    const sellingRows = sellingItems.map(item => {
      // Format recipe as CODE:QUANTITY|CODE:QUANTITY
      const recipeStr = item.recipe?.map(r => {
        const ingredient = menu.find(m => m.id === r.ingredientId);
        return `${ingredient?.code || r.ingredientId}:${r.quantity}`;
      }).join('|') || '';

      // Format add-ons as NAME_OR_CODE:PRICE:QUANTITY (liên kết với mặt hàng trong kho)
      const addOnsStr = item.addOns?.map(a => {
        const inv = menu.find(m => m.id === a.inventoryItemId);
        const nameOrCode = inv?.code || a.name;
        return `${nameOrCode}:${a.price}:${a.quantity || 1}`;
      }).join('|') || '';

      return {
        'Loại': 'Món bán',
        'Mã món': item.code,
        'Tên món': item.name,
        'Giá bán': Number(item.price) || 0,
        'Giá vốn': Number(item.costPrice) || 0,
        'Nhóm': item.category || 'Món mới',
        'Đơn vị': item.unit || 'Phần',
        'Trạng thái': item.status === 'available' ? 'Đang bán' : 'Hết món',
        'Tồn kho': Number(item.stock) || 0,
        'Thành phần (Công thức)': recipeStr,
        'Món thêm': addOnsStr
      };
    });

    // Nguyên liệu trong kho: Dùng để định lượng món ăn hoặc quản lý kho, KHÔNG ĐƯỢC BÁN
    const inventoryRows = inventoryItems.map(item => {
      return {
        'Loại': 'Nguyên liệu',
        'Mã món': item.code,
        'Tên món': item.name,
        'Giá bán': 0, // Nguyên liệu bắt buộc không có giá bán
        'Giá vốn': Number(item.costPrice) || 0,
        'Nhóm': 'Nguyên Liệu', // Đúng theo yêu cầu người dùng: "với nhóm là Nguyên Liệu"
        'Đơn vị': item.unit || 'kg',
        'Trạng thái': item.status === 'available' ? 'Còn hàng' : 'Hết hàng',
        'Tồn kho': Number(item.stock) || 0,
        'Thành phần (Công thức)': '',
        'Món thêm': ''
      };
    });

    const exportData = [...sellingRows, ...inventoryRows];

    const ws = XLSX.utils.json_to_sheet(exportData);

    // Thiết lập độ rộng cột cho bảng tính Excel đẹp mắt và chuyên nghiệp
    ws['!cols'] = [
      { wch: 14 }, // Loại
      { wch: 12 }, // Mã món
      { wch: 28 }, // Tên món
      { wch: 14 }, // Giá bán
      { wch: 14 }, // Giá vốn
      { wch: 18 }, // Nhóm
      { wch: 10 }, // Đơn vị
      { wch: 14 }, // Trạng thái
      { wch: 12 }, // Tồn kho
      { wch: 35 }, // Thành phần (Công thức)
      { wch: 30 }  // Món thêm
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Thực đơn & Kho hàng");
    XLSX.writeFile(wb, `Thuc_don_va_Kho_hang_${new Date().getTime()}.xlsx`);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      const bstr = evt.target?.result;
      const wb = XLSX.read(bstr, { type: 'binary' });

      // Gom tất cả các dòng dữ liệu từ các sheet của file Excel
      const allRows: any[] = [];
      wb.SheetNames.forEach(sheetName => {
        const sheet = wb.Sheets[sheetName];
        if (sheet) {
          const sheetData = XLSX.utils.sheet_to_json(sheet) as any[];
          if (Array.isArray(sheetData)) {
            const isInvSheet = sheetName.toLowerCase().includes('nguyên liệu') || sheetName.toLowerCase().includes('kho');
            sheetData.forEach(row => {
              if (isInvSheet && !row['Loại'] && !row['Loại hàng']) {
                row['Loại'] = 'Nguyên liệu';
              }
              allRows.push(row);
            });
          }
        }
      });

      if (allRows.length === 0) {
        alert('Tệp Excel không có dữ liệu hoặc định dạng không đúng. Vui lòng kiểm tra lại.');
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }

      // Hàm kiểm tra một dòng có phải là NGUYÊN LIỆU KHO hay không
      const isInventoryRow = (row: any): boolean => {
        const rawType = String(row['Loại'] || row['Loại hàng'] || row['Loại hệ thống'] || row['Phân loại'] || '').trim().toLowerCase();
        const rawCategory = String(row['Nhóm'] || row['Danh mục'] || row['Nhóm hàng'] || '').trim().toLowerCase();
        const rawCode = String(row['Mã món'] || row['Mã hàng'] || row['Mã nguyên liệu'] || row['Mã'] || '').trim().toUpperCase();
        const rawPrice = parseExcelNumber(row['Giá bán']);

        return (
          rawType.includes('nguyên liệu') ||
          rawType.includes('nguyen lieu') ||
          rawType.includes('kho') ||
          rawType.includes('goods') ||
          rawType.includes('hàng hóa') ||
          rawType.includes('hang hoa') ||
          rawCategory.includes('nguyên liệu') ||
          rawCategory.includes('nguyen lieu') ||
          rawCategory.includes('kho') ||
          (rawCode.startsWith('NL') && rawPrice === 0)
        );
      };

      // TÁCH BIỆT 2 NHÓM DÒNG: NGUYÊN LIỆU VÀ MÓN BÁN
      const inventoryRows: any[] = [];
      const dishRows: any[] = [];

      allRows.forEach(row => {
        const rawName = String(row['Tên món'] || row['Tên hàng'] || row['Tên nguyên liệu'] || row['Tên'] || '').trim();
        const rawCode = String(row['Mã món'] || row['Mã hàng'] || row['Mã nguyên liệu'] || row['Mã'] || '').trim();
        if (!rawName && !rawCode) return; // Bỏ qua dòng trống

        if (isInventoryRow(row)) {
          inventoryRows.push(row);
        } else {
          dishRows.push(row);
        }
      });

      const totalItems = inventoryRows.length + dishRows.length;
      if (totalItems === 0) {
        alert('Không tìm thấy dòng dữ liệu hợp lệ trong tệp Excel.');
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }

      setIsImporting(true);

      const newMenuCategories = new Set(categories.includes('Tất cả') ? categories : ['Tất cả', ...categories]);
      const seenMenuCatsLower = new Set(Array.from(newMenuCategories).map(c => c.toLowerCase().trim()));
      const newInventoryCategories = new Set(inventoryCategories);
      const seenInvCatsLower = new Set(Array.from(newInventoryCategories).map(c => c.toLowerCase().trim()));
      let menuCategoriesUpdated = false;
      let inventoryCategoriesUpdated = false;

      const ensureMenuCatRecorded = (cat: string): string => {
        const rawTrimmed = String(cat || '').trim();
        const clean = (!rawTrimmed || rawTrimmed.toLowerCase() === 'tất cả') ? 'Món mới' : rawTrimmed;
        const lower = clean.toLowerCase();
        const existingMatch = Array.from(newMenuCategories).find(
          c => c.toLowerCase().trim() !== 'tất cả' && c.toLowerCase().trim() === lower
        );
        if (existingMatch) return existingMatch;
        seenMenuCatsLower.add(lower);
        newMenuCategories.add(clean);
        menuCategoriesUpdated = true;
        return clean;
      };

      const ensureInvCatRecorded = (cat: string): string => {
        const clean = String(cat || '').trim() || 'Nguyên liệu';
        const lower = clean.toLowerCase();
        const existingMatch = Array.from(newInventoryCategories).find(c => c.toLowerCase().trim() === lower);
        if (existingMatch) return existingMatch;
        seenInvCatsLower.add(lower);
        newInventoryCategories.add(clean);
        inventoryCategoriesUpdated = true;
        return clean;
      };

      // =========================================================================
      // GIAI ĐOẠN 1: IMPORT NGUYÊN LIỆU KHO HÀNG TRƯỚC
      // (Tất cả nguyên liệu được lưu trước để có mã NL... và ID trong hệ thống)
      // =========================================================================
      const inventoryByCode = new Map<string, MenuItem>();
      const inventoryByName = new Map<string, MenuItem>();
      const inventoryById = new Map<string, MenuItem>();

      // Đưa toàn bộ nguyên liệu kho hiện có trong menu vào bộ tra cứu
      menu.forEach(item => {
        if (item.isInventory || item.type === 'goods' || item.category === 'Nguyên liệu') {
          if (item.code) inventoryByCode.set(item.code.toLowerCase().trim(), item);
          if (item.name) inventoryByName.set(item.name.toLowerCase().trim(), item);
          inventoryById.set(item.id, item);
        }
      });

      let goodsSeq = menu.filter(i => i.isInventory || i.type === 'goods' || i.category === 'Nguyên liệu').length;
      let savedInventoryCount = 0;

      try {
        for (let i = 0; i < inventoryRows.length; i++) {
          const row = inventoryRows[i];
          setImportProgress({
            current: i + 1,
            total: totalItems,
            phase: `Giai đoạn 1/2: Đang nhập & cấp mã Nguyên liệu kho (${i + 1}/${inventoryRows.length})`
          });

          const rawCode = String(row['Mã món'] || row['Mã hàng'] || row['Mã nguyên liệu'] || row['Mã'] || '').trim();
          const rawName = String(row['Tên món'] || row['Tên hàng'] || row['Tên nguyên liệu'] || row['Tên'] || '').trim();
          const rawCategory = String(row['Nhóm'] || row['Danh mục'] || row['Nhóm hàng'] || 'Nguyên liệu').trim();
          const rawCostPrice = row['Giá vốn'] !== undefined && row['Giá vốn'] !== '' ? parseExcelNumber(row['Giá vốn']) : undefined;
          const rawUnit = String(row['Đơn vị'] || row['Đơn vị tính'] || 'kg').trim();
          const rawStock = parseExcelNumber(row['Tồn kho']);
          const rawStatus = String(row['Trạng thái'] || '').toLowerCase();

          // Tìm nguyên liệu đã tồn tại theo mã hoặc theo tên
          let existing = rawCode ? inventoryByCode.get(rawCode.toLowerCase()) : undefined;
          if (!existing && rawName) {
            existing = inventoryByName.get(rawName.toLowerCase());
          }

          let code = rawCode;
          if (!code) {
            if (existing && existing.code) {
              code = existing.code;
            } else {
              goodsSeq++;
              code = `NL${goodsSeq.toString().padStart(3, '0')}`;
            }
          }

          let itemToSave: MenuItem;
          if (existing) {
            itemToSave = {
              ...existing,
              name: rawName || existing.name,
              code: code,
              price: 0, // Bắt buộc nguyên liệu không có giá bán
              costPrice: rawCostPrice !== undefined ? rawCostPrice : existing.costPrice,
              category: rawCategory || existing.category || 'Nguyên liệu',
              unit: rawUnit || existing.unit || 'kg',
              stock: row['Tồn kho'] !== undefined && row['Tồn kho'] !== '' ? rawStock : existing.stock,
              status: (rawStatus.includes('hết') || rawStatus.includes('out')) ? 'out_of_stock' : 'available',
              type: 'goods',
              isInventory: true,
              recipe: [],
              addOns: []
            };
          } else {
            itemToSave = {
              id: Math.random().toString(36).substr(2, 9),
              code: code,
              name: rawName || 'Nguyên liệu mới',
              price: 0, // Bắt buộc nguyên liệu không có giá bán
              costPrice: rawCostPrice || 0,
              category: rawCategory || 'Nguyên liệu',
              unit: rawUnit || 'kg',
              stock: rawStock,
              status: (rawStatus.includes('hết') || rawStatus.includes('out')) ? 'out_of_stock' : 'available',
              type: 'goods',
              isInventory: true,
              recipe: [],
              addOns: []
            };
          }
          itemToSave.category = ensureInvCatRecorded(itemToSave.category);
          if (existing) {
            await onUpdateItem(itemToSave);
          } else {
            await onAddItem(itemToSave);
          }

          savedInventoryCount++;
          // Cập nhật ngay vào danh bạ tra cứu để Giai đoạn 2 (Món bán) liên kết chính xác
          if (itemToSave.code) inventoryByCode.set(itemToSave.code.toLowerCase().trim(), itemToSave);
          if (itemToSave.name) inventoryByName.set(itemToSave.name.toLowerCase().trim(), itemToSave);
          inventoryById.set(itemToSave.id, itemToSave);
        }

        // =========================================================================
        // GIAI ĐOẠN 2: IMPORT MÓN BÁN & LIÊN KẾT CÔNG THỨC (RECIPE) + MÓN THÊM
        // (Lúc này toàn bộ nguyên liệu đã có mã NL... và ID trong hệ thống)
        // =========================================================================
        // Chỉ khớp cập nhật với món ĐÃ CÓ SẴN trong cửa hàng trước khi bấm Import (tối đa 1 lần/món),
        // tránh việc 2 dòng khác món nhưng trùng mã hoặc trùng tên khác nhóm trong cùng 1 file Excel ghi đè mất nhau!
        const preExistingDishes = menu.filter(
          item => !item.isInventory && item.type !== 'goods' && item.category !== 'Nguyên liệu'
        );
        const claimedExistingDishIds = new Set<string>();
        const usedDishCodes = new Set<string>(
          preExistingDishes.map(d => (d.code || '').toLowerCase().trim()).filter(Boolean)
        );
        const usedBatchCodes = new Set<string>();

        let dishSeq = preExistingDishes.length;
        let savedDishCount = 0;

        // Hàm hỗ trợ tìm hoặc tự sinh nguyên liệu kho nếu công thức có tên nguyên liệu mới
        const getOrCreateIngredient = async (nameOrCode: string): Promise<MenuItem> => {
          const raw = String(nameOrCode || '').trim();
          const query = raw.toLowerCase();
          if (inventoryByCode.has(query)) return inventoryByCode.get(query)!;
          if (inventoryByName.has(query)) return inventoryByName.get(query)!;
          if (inventoryById.has(query)) return inventoryById.get(query)!;

          // Hỗ trợ trường hợp Excel ghi dạng "NL001 - Lươn tươi"
          if (raw.includes(' - ')) {
            const [cPart, ...nParts] = raw.split(' - ');
            const codeQ = cPart.trim().toLowerCase();
            const nameQ = nParts.join(' - ').trim().toLowerCase();
            if (inventoryByCode.has(codeQ)) return inventoryByCode.get(codeQ)!;
            if (inventoryByName.has(nameQ)) return inventoryByName.get(nameQ)!;
          }

          // Kiểm tra toàn bộ danh mục menu xem có món nào trùng mã hoặc tên
          const matchedByCode = menu.find(m => m.code?.toLowerCase().trim() === query);
          if (matchedByCode) return matchedByCode;
          const matchedByName = menu.find(m => m.name?.toLowerCase().trim() === query);
          if (matchedByName) return matchedByName;

          // Nếu chưa có, tự động tạo nguyên liệu mới vào kho
          goodsSeq++;
          const newCode = `NL${goodsSeq.toString().padStart(3, '0')}`;
          const newIng: MenuItem = {
            id: Math.random().toString(36).substr(2, 9),
            code: newCode,
            name: raw,
            price: 0,
            costPrice: 0,
            category: 'Nguyên liệu',
            unit: 'đơn vị',
            type: 'goods',
            status: 'available',
            stock: 0,
            recipe: [],
            addOns: [],
            isInventory: true
          };
          const canonicalInvCat = ensureInvCatRecorded('Nguyên liệu');
          newIng.category = canonicalInvCat;
          await onAddItem(newIng);
          inventoryByCode.set(newIng.code.toLowerCase().trim(), newIng);
          inventoryByName.set(newIng.name.toLowerCase().trim(), newIng);
          inventoryById.set(newIng.id, newIng);
          savedInventoryCount++;
          return newIng;
        };

        for (let j = 0; j < dishRows.length; j++) {
          const row = dishRows[j];
          setImportProgress({
            current: inventoryRows.length + j + 1,
            total: totalItems,
            phase: `Giai đoạn 2/2: Đang tải Món bán & liên kết công thức (${j + 1}/${dishRows.length})`
          });

          const rawCode = String(row['Mã món'] || row['Mã hàng'] || row['Mã'] || '').trim();
          const rawName = String(row['Tên món'] || row['Tên hàng'] || row['Tên'] || '').trim();
          const rawCategory = String(row['Nhóm'] || row['Danh mục'] || 'Món mới').trim();
          const rawPrice = parseExcelNumber(row['Giá bán']);
          const rawCostPrice = row['Giá vốn'] !== undefined && row['Giá vốn'] !== '' ? parseExcelNumber(row['Giá vốn']) : undefined;
          const rawUnit = String(row['Đơn vị'] || row['Đơn vị tính'] || 'Phần').trim();
          const rawStock = parseExcelNumber(row['Tồn kho']);
          const rawStatus = String(row['Trạng thái'] || '').toLowerCase();

          const codeLower = rawCode.toLowerCase();
          const nameLower = rawName.toLowerCase();
          const catLower = rawCategory.toLowerCase();

          // 1. Ưu tiên khớp món cũ theo Mã món (chưa bị dòng khác trong cùng file Excel chiếm dụng)
          let existing: MenuItem | undefined = undefined;
          if (codeLower && !usedBatchCodes.has(codeLower)) {
            existing = preExistingDishes.find(
              d => !claimedExistingDishIds.has(d.id) && (d.code || '').toLowerCase().trim() === codeLower
            );
          }
          // 2. Dự phòng khớp theo Tên món + CÙNG Nhóm món (tránh ghi đè món trùng tên nhưng thuộc nhóm khác, VD: Lươn xào sả ớt ở LƯƠN MÓN vs SÚP)
          if (!existing && nameLower) {
            existing = preExistingDishes.find(
              d =>
                !claimedExistingDishIds.has(d.id) &&
                (d.name || '').toLowerCase().trim() === nameLower &&
                (d.category || '').toLowerCase().trim() === catLower
            );
          }

          if (existing) {
            claimedExistingDishIds.add(existing.id);
          }

          const allocateUniqueDishCode = (): string => {
            let candidate = '';
            do {
              dishSeq++;
              candidate = `MA${dishSeq.toString().padStart(3, '0')}`;
            } while (usedDishCodes.has(candidate.toLowerCase()) || usedBatchCodes.has(candidate.toLowerCase()));
            return candidate;
          };

          let code = rawCode;
          if (!code) {
            code = existing?.code && !usedBatchCodes.has(existing.code.toLowerCase().trim())
              ? existing.code
              : allocateUniqueDishCode();
          } else if (usedBatchCodes.has(code.toLowerCase())) {
            // File Excel có 2 dòng món khác nhau nhưng bị gõ trùng Mã món (VD: 2 dòng cùng MA037 hoặc MA042): cấp mã mới để không mất món!
            code = allocateUniqueDishCode();
          }
          usedBatchCodes.add(code.toLowerCase().trim());
          usedDishCodes.add(code.toLowerCase().trim());

          let itemToSave: MenuItem;
          let isNew = false;

          if (existing) {
            itemToSave = {
              ...existing,
              name: rawName || existing.name,
              code: code,
              price: row['Giá bán'] !== undefined && row['Giá bán'] !== '' ? rawPrice : existing.price,
              costPrice: rawCostPrice !== undefined ? rawCostPrice : existing.costPrice,
              category: rawCategory || existing.category || 'Món mới',
              unit: rawUnit || existing.unit || 'Phần',
              stock: row['Tồn kho'] !== undefined && row['Tồn kho'] !== '' ? rawStock : existing.stock,
              status: (rawStatus.includes('hết') || rawStatus.includes('out')) ? 'out_of_stock' : 'available',
              type: 'dish',
              isInventory: false,
              recipe: existing.recipe ? existing.recipe.map(r => ({ ...r })) : [],
              addOns: existing.addOns ? existing.addOns.map(a => ({ ...a })) : []
            };
          } else {
            isNew = true;
            itemToSave = {
              id: Math.random().toString(36).substr(2, 9),
              code: code,
              name: rawName || 'Món mới',
              price: rawPrice,
              costPrice: rawCostPrice || 0,
              category: rawCategory || 'Món mới',
              unit: rawUnit || 'Phần',
              stock: rawStock,
              status: (rawStatus.includes('hết') || rawStatus.includes('out')) ? 'out_of_stock' : 'available',
              type: 'dish',
              isInventory: false,
              recipe: [],
              addOns: []
            };
          }

          // Phân tích cột Thành phần / Công thức (Recipe)
          const recipeColKey = Object.keys(row).find(k => {
            const l = k.toLowerCase();
            return l.includes('thành phần') || l.includes('công thức') || l.includes('định lượng') || l.includes('recipe');
          });
          const rawRecipeVal = recipeColKey ? row[recipeColKey] : undefined;
          let calculatedCostPrice = 0;

          if (rawRecipeVal !== undefined && rawRecipeVal !== null && String(rawRecipeVal).trim() !== '') {
            const recipeStr = String(rawRecipeVal).trim();
            itemToSave.recipe = [];
            // Tách các thành phần: cho phép ngăn cách bởi |, ;, xuống dòng, +, hoặc dấu phẩy ngăn giữa 2 thành phần (có dấu : phía sau)
            const parts = recipeStr.split(/(?:[|;\n+]|,(?=\s*[^:,|;\n+]+\s*:))/);
            for (const part of parts) {
              if (!part.trim()) continue;
              const subParts = part.split(':');
              const ingKey = subParts[0]?.trim();
              const qtyRaw = subParts.slice(1).join(':').trim();
              if (ingKey && qtyRaw) {
                // Hỗ trợ cả dấu chấm và dấu phẩy thập phân: "0.1", "0,1", "0,25 kg"
                const qtyNormalized = qtyRaw.replace(',', '.');
                const match = qtyNormalized.match(/[0-9]+(?:\.[0-9]+)?/);
                const qty = match ? parseFloat(match[0]) : 0;
                if (!isNaN(qty) && qty > 0) {
                  const ingredient = await getOrCreateIngredient(ingKey);
                  itemToSave.recipe.push({
                    ingredientId: ingredient.id,
                    name: ingredient.name,
                    quantity: qty,
                    unit: ingredient.unit
                  });
                  calculatedCostPrice += ((ingredient.costPrice || 0) * qty);
                }
              }
            }
          }

          // Tự động tính giá vốn nếu chưa thiết lập giá vốn thủ công
          if ((itemToSave.costPrice === 0 || rawCostPrice === undefined) && calculatedCostPrice > 0) {
            itemToSave.costPrice = calculatedCostPrice;
          }

          // Phân tích cột Món thêm (Topping / Add-ons)
          const addOnsColKey = Object.keys(row).find(k => {
            const l = k.toLowerCase();
            return l.includes('món thêm') || l.includes('món kèm') || l.includes('topping') || l.includes('addon');
          });
          const rawAddOnsVal = addOnsColKey ? row[addOnsColKey] : undefined;

          if (rawAddOnsVal !== undefined && rawAddOnsVal !== null && String(rawAddOnsVal).trim() !== '') {
            const addOnsStr = String(rawAddOnsVal).trim();
            itemToSave.addOns = [];
            const parts = addOnsStr.split(/(?:[|;\n]|,(?=\s*[^:,|;\n]+\s*:))/);
            for (const part of parts) {
              if (!part.trim()) continue;
              const [nameOrCode, priceStr, qtyStr] = part.split(':');
              if (nameOrCode) {
                const price = priceStr ? parseExcelNumber(priceStr) : 0;
                const qty = qtyStr ? parseExcelNumber(qtyStr) : 1;
                const inv = await getOrCreateIngredient(nameOrCode);
                itemToSave.addOns.push({
                  id: Math.random().toString(36).substr(2, 7),
                  inventoryItemId: inv.id,
                  name: inv.name,
                  unit: inv.unit || 'phần',
                  quantity: qty || 1,
                  price: !isNaN(price) ? price : 0,
                  costPrice: inv.costPrice || 0
                });
              }
            }
          }

          itemToSave.category = ensureMenuCatRecorded(itemToSave.category);

          // Lưu món bán
          if (isNew) {
            await onAddItem(itemToSave);
          } else {
            await onUpdateItem(itemToSave);
          }

          savedDishCount++;
        }

        // Cập nhật đồng bộ cả danh mục Thực đơn và danh mục Kho trong 1 lần ghi nguyên tử duy nhất (tránh đua lệnh bất đồng bộ ghi đè mất nhóm món)
        if (menuCategoriesUpdated || inventoryCategoriesUpdated) {
          if (onSyncImportCategories) {
            await onSyncImportCategories(
              menuCategoriesUpdated ? Array.from(newMenuCategories) : undefined,
              inventoryCategoriesUpdated ? Array.from(newInventoryCategories) : undefined
            );
          } else {
            if (menuCategoriesUpdated && onUpdateCategories) {
              await onUpdateCategories(Array.from(newMenuCategories));
            }
            if (inventoryCategoriesUpdated && onUpdateInventoryCategories) {
              await onUpdateInventoryCategories(Array.from(newInventoryCategories));
            }
          }
        }

        if (fileInputRef.current) fileInputRef.current.value = '';
        alert(`Nhập dữ liệu Excel thành công:\n- Nguyên liệu kho (đã nạp & cấp mã trước): ${savedInventoryCount}\n- Món bán (đã liên kết công thức & món kèm): ${savedDishCount}`);
      } catch (err: any) {
        console.error('Lỗi khi lưu dữ liệu nhập Excel:', err);
        alert(`Có lỗi xảy ra khi lưu vào hệ thống: ${err?.message || 'Vui lòng kiểm tra lại kết nối mạng'}`);
      } finally {
        setIsImporting(false);
        setImportProgress(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsBinaryString(file);
  };

  const [newItem, setNewItem] = useState<Partial<MenuItem>>({
    name: '',
    price: 0,
    costPrice: 0,
    category: categories[1] || '',
    unit: 'Đĩa',
    type: 'dish',
    status: 'available',
    stock: 0,
    recipe: [],
    addOns: []
  });

  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false);

  const inventoryItems = useMemo(() => {
    return menu.filter(item => 
      item.isInventory || 
      item.type === 'goods' || 
      item.category === 'Nguyên liệu' || 
      item.category === 'Nguyên Liệu' ||
      item.category?.toLowerCase().includes('kho') ||
      item.category?.toLowerCase().includes('nguyên liệu')
    );
  }, [menu]);

  const filtered = menu.filter(item => {
    const isInvItem = item.isInventory || item.type === 'goods';
    if (isInvItem) return false;
    const matchesCat = activeCategory === 'Tất cả' || item.category === activeCategory;
    const matchesSearch = item.name.toLowerCase().includes(search.toLowerCase()) || item.code.toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesSearch;
  }).sort((a, b) => {
    if (a.displayOrder !== undefined && b.displayOrder !== undefined) {
      return a.displayOrder - b.displayOrder;
    }
    if (a.displayOrder !== undefined) return -1;
    if (b.displayOrder !== undefined) return 1;
    return a.name.localeCompare(b.name);
  });

  const handleQuickSave = () => {
    Object.entries(quickPrices).forEach(([id, price]) => {
      const item = menu.find(i => i.id === id);
      if (item && item.price !== (price as number)) {
        onUpdateItem({ ...item, price: price as number });
      }
    });
    setIsQuickUpdate(false);
    setQuickPrices({});
  };

  const handleSave = () => {
    if (!newItem.name || !newItem.price) return;
    if (!newItem.category || !newItem.category.trim() || newItem.category === 'Tất cả') {
      alert('Vui lòng chọn hoặc bấm nút (+) để tạo Nhóm thực đơn trước khi lưu món!');
      setShowAddCat(true);
      return;
    }

    // Validate add-ons: strictly from inventory
    if (newItem.addOns && newItem.addOns.length > 0) {
      const invalidAddon = newItem.addOns.find(a => !a.inventoryItemId);
      if (invalidAddon) {
        alert('Món ăn kèm bắt buộc phải chọn từ Kho hàng. Vui lòng chọn mặt hàng cho tất cả món kèm!');
        return;
      }
    }
    
    if (editingItem) {
      onUpdateItem({
        ...editingItem,
        ...newItem as MenuItem,
        type: 'dish',
        isInventory: false
      });
    } else {
      // Auto-generate code for dishes
      const count = menu.filter(i => !i.isInventory && i.type !== 'goods').length + 1;
      const code = `MA${count.toString().padStart(3, '0')}`;

      onAddItem({
        ...newItem as MenuItem,
        id: Math.random().toString(36).substr(2, 9),
        code,
        stock: newItem.stock || 0,
        type: 'dish',
        isInventory: false
      });
    }
    setShowAdd(false);
    setEditingItem(null);
    setNewItem({ name: '', price: 0, costPrice: 0, category: categories[1] || '', unit: 'Đĩa', type: 'dish', isInventory: false, status: 'available', stock: 0, recipe: [], addOns: [], image: '' });
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const MAX_WIDTH = 800;
      const MAX_HEIGHT = 600;
      let width = img.width;
      let height = img.height;

      if (width > height) {
        if (width > MAX_WIDTH) {
          height *= MAX_WIDTH / width;
          width = MAX_WIDTH;
        }
      } else {
        if (height > MAX_HEIGHT) {
          width *= MAX_HEIGHT / height;
          height = MAX_HEIGHT;
        }
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0, width, height);
      
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      setNewItem({ ...newItem, image: dataUrl });
      URL.revokeObjectURL(objectUrl);
    };
    
    img.src = objectUrl;
  };
  const handleEdit = (item: MenuItem) => {
    setEditingItem(item);
    setNewItem({ ...item });
    setShowAdd(true);
  };

  const calculateCostPrice = (recipe: RecipeItem[]) => {
    if (!recipe || recipe.length === 0) return 0;
    return Math.round(recipe.reduce((total, r) => {
      const ingredient = menu.find(m => m.id === r.ingredientId);
      if (ingredient) {
        return total + ((Number(ingredient.costPrice) || 0) * (Number(r.quantity) || 0));
      }
      return total;
    }, 0));
  };

  const addRecipeItem = () => {
    const recipe = newItem.recipe || [];
    setNewItem({ ...newItem, recipe: [...recipe, { ingredientId: '', name: '', quantity: 1, unit: 'kg' }] });
  };

  const addAddOn = () => {
    if (inventoryItems.length === 0) {
      alert('Chưa có mặt hàng trong kho! Vui lòng vào mục "Kho hàng" để tạo mặt hàng (VD: Bánh mì, Trân châu, Trứng...) trước khi thêm món ăn kèm.');
      return;
    }
    const addOns = newItem.addOns || [];
    const firstInv = inventoryItems[0];
    setNewItem({ 
      ...newItem, 
      addOns: [
        ...addOns, 
        { 
          id: Math.random().toString(36).substr(2, 7), 
          inventoryItemId: firstInv ? firstInv.id : '',
          name: firstInv ? firstInv.name : '', 
          unit: firstInv ? firstInv.unit : 'cái',
          quantity: 1,
          price: 0, 
          costPrice: firstInv ? (firstInv.costPrice || 0) : 0 
        }
      ] 
    });
  };

  return (
    <div className="p-4 md:p-8 space-y-4 md:space-y-6 h-full overflow-y-auto">
      <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center border-b border-black/10 dark:border-white/10 pb-4 gap-4 xl:gap-0">
        <div className="flex items-center gap-2.5">
          <UtensilsCrossed className="w-6 h-6 text-emerald-500" />
          <h2 className="text-xl md:text-2xl font-bold text-gray-900 dark:text-white">Thực đơn</h2>
        </div>
        <div className="flex flex-wrap lg:flex-nowrap gap-2 md:gap-3 w-full xl:w-auto">
          <input 
            type="file" 
            ref={fileInputRef} 
            className="hidden" 
            accept=".xlsx, .xls" 
            onChange={handleImport}
          />
          <button 
            onClick={() => {
              setNewItem({ 
                name: '', 
                price: 0, 
                costPrice: 0, 
                category: categories[1] || '', 
                unit: 'Đĩa', 
                type: 'dish', 
                isInventory: false, 
                status: 'available', 
                stock: 0, 
                recipe: [], 
                addOns: [], 
                image: '' 
              });
              setShowAdd(true);
            }}
            className="order-1 lg:order-none w-full lg:w-auto flex items-center justify-center gap-2 px-4 py-3 lg:py-2 bg-emerald-500 text-white rounded-xl text-base lg:text-sm font-bold hover:bg-emerald-400 transition-all cursor-pointer"
          >
            <Plus className="w-5 h-5 lg:w-4 lg:h-4" /> Thêm món mới
          </button>
          
          <button 
            disabled={isImporting}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "order-2 lg:order-none flex-1 lg:flex-none flex flex-col md:flex-row items-center justify-center gap-1 md:gap-2 px-2 md:px-4 py-2 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl text-[10px] md:text-sm text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/10 dark:hover:bg-white/10 transition-all cursor-pointer",
              isImporting && "opacity-50 cursor-not-allowed"
            )}
          >
            {isImporting ? <Loader2 className="w-4 h-4 animate-spin text-emerald-500" /> : <Upload className="w-4 h-4" />}
            <span>{isImporting ? 'Đang lưu...' : <>Import<span className="hidden md:inline"> Excel</span></>}</span>
          </button>
          <button 
            onClick={handleExport}
            className="order-3 lg:order-none flex-1 lg:flex-none flex flex-col md:flex-row items-center justify-center gap-1 md:gap-2 px-2 md:px-4 py-2 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl text-[10px] md:text-sm text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/10 dark:hover:bg-white/10 transition-all cursor-pointer"
          >
            <Download className="w-4 h-4" /> <span>Export<span className="hidden md:inline"> Excel</span></span>
          </button>
          <button 
            onClick={() => {
              if (isQuickUpdate) {
                handleQuickSave();
              } else {
                setIsQuickUpdate(true);
                const prices: Record<string, number> = {};
                filtered.forEach(item => prices[item.id] = item.price);
                setQuickPrices(prices);
              }
            }}
            className={cn(
              "order-4 lg:order-none flex-1 lg:flex-none flex flex-col md:flex-row items-center justify-center gap-1 md:gap-2 px-2 md:px-4 py-2 rounded-xl text-[10px] md:text-sm font-bold transition-all cursor-pointer",
              isQuickUpdate ? "bg-emerald-500 text-white" : "bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 text-emerald-600 dark:text-emerald-500 hover:bg-black/10 dark:hover:bg-white/10"
            )}
          >
            {isQuickUpdate ? <Check className="w-4 h-4" /> : <Edit2 className="w-4 h-4" />}
            <span>{isQuickUpdate ? 'Lưu' : 'Sửa nhanh'}</span>
          </button>
          {isQuickUpdate && (
            <button 
              onClick={() => setIsQuickUpdate(false)}
              className="order-5 lg:order-none flex flex-col md:flex-row items-center justify-center gap-1 md:gap-2 px-3 md:px-4 py-2 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl text-[10px] md:text-sm text-rose-600 dark:text-rose-500 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" /> Hủy
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-6 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 p-6 rounded-2xl">
        <div className="relative">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-500" />
          <input 
            type="text" 
            placeholder="Tìm theo mã hoặc tên..."
            className="w-full bg-gray-100 dark:bg-black/20 border border-black/10 dark:border-white/10 rounded-xl py-4 pl-12 pr-4 text-gray-900 dark:text-white text-lg focus:outline-none focus:border-emerald-500/50 transition-all"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="relative">
          <button 
            onClick={() => setShowCategoryDropdown(!showCategoryDropdown)}
            className="w-full md:w-auto px-5 py-3 bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-xl flex items-center justify-between gap-4 text-gray-900 dark:text-white font-bold shadow-sm hover:border-emerald-500/50 transition-all"
          >
            <div className="flex items-center gap-2">
              <Filter className="w-5 h-5 text-emerald-500" />
              <span>NHÓM MÓN: <span className="text-emerald-600 dark:text-emerald-500 font-bold ml-1">{activeCategory}</span></span>
            </div>
            <ChevronDown className={cn("w-4 h-4 text-gray-500 transition-transform", showCategoryDropdown ? "rotate-180" : "")} />
          </button>
          
          {showCategoryDropdown && (
            <>
              <div 
                className="fixed inset-0 z-30"
                onClick={() => setShowCategoryDropdown(false)}
              ></div>
              <div className="absolute top-full mt-2 left-0 w-full sm:w-[380px] md:w-[420px] max-w-[95vw] bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-2xl shadow-2xl z-40 p-2 flex flex-col gap-1 max-h-[65vh] overflow-y-auto custom-scrollbar">
                {categories.map((cat, idx) => (
                  <div 
                    key={cat} 
                    className={cn(
                      "flex items-center justify-between gap-1 p-1 rounded-xl transition-all",
                      activeCategory === cat
                        ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold" 
                        : "hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300"
                    )}
                  >
                    {/* Tên nhóm món & Checkmark */}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveCategory(cat);
                        setShowCategoryDropdown(false);
                      }}
                      className="flex items-center gap-2 flex-1 min-w-0 py-2 px-2 text-left text-sm cursor-pointer"
                    >
                      {activeCategory === cat ? (
                        <Check className="w-4 h-4 text-emerald-500 shrink-0" />
                      ) : (
                        <div className="w-4 h-4 shrink-0" />
                      )}
                      <span className="truncate">{cat}</span>
                    </button>

                    {/* Cụm nút thao tác: Luôn hiển thị rõ ràng trên cả mobile & desktop */}
                    {cat !== 'Tất cả' && (
                      <div className="flex items-center gap-1 shrink-0 pr-1">
                        {/* Di chuyển lên */}
                        {idx > 1 && onUpdateCategories && (
                          <button 
                            type="button"
                            onClick={(e) => { e.stopPropagation(); moveCategory(idx, 'left'); }}
                            className="w-7 h-7 rounded-lg bg-black/5 dark:bg-white/10 hover:bg-emerald-500 hover:text-white text-gray-600 dark:text-gray-300 flex items-center justify-center transition-all cursor-pointer shadow-sm active:scale-95"
                            title="Di chuyển lên"
                            aria-label="Di chuyển lên"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {/* Di chuyển xuống */}
                        {idx > 0 && idx < categories.length - 1 && onUpdateCategories && (
                          <button 
                            type="button"
                            onClick={(e) => { e.stopPropagation(); moveCategory(idx, 'right'); }}
                            className="w-7 h-7 rounded-lg bg-black/5 dark:bg-white/10 hover:bg-emerald-500 hover:text-white text-gray-600 dark:text-gray-300 flex items-center justify-center transition-all cursor-pointer shadow-sm active:scale-95"
                            title="Di chuyển xuống"
                            aria-label="Di chuyển xuống"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {/* Sửa tên nhóm (Cây bút) */}
                        {onRenameCategory && (
                          <button 
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingCategory(cat);
                              setEditingCategoryName(cat);
                              setEditingCategoryError('');
                            }}
                            className="w-7 h-7 rounded-lg bg-blue-500/15 hover:bg-blue-500 hover:text-white text-blue-600 dark:text-blue-400 flex items-center justify-center transition-all cursor-pointer shadow-sm active:scale-95"
                            title="Sửa tên nhóm"
                            aria-label="Sửa tên nhóm"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {/* Xóa nhóm (Thùng rác) */}
                        <button 
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteCategory(cat);
                          }}
                          className="w-7 h-7 rounded-lg bg-rose-500/15 hover:bg-rose-500 hover:text-white text-rose-600 dark:text-rose-400 flex items-center justify-center transition-all cursor-pointer shadow-sm active:scale-95"
                          title="Xóa nhóm"
                          aria-label="Xóa nhóm"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                <div className="pt-2 border-t border-black/10 dark:border-white/10 mt-1">
                  <button
                    onClick={() => {
                      setShowAddCat(true);
                      setShowCategoryDropdown(false);
                    }}
                    className="w-full px-3 py-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-lg text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Thêm nhóm món mới
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6">
        {filtered.map((item, idx) => (
          <div key={item.id} className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden flex flex-row md:flex-col group hover:border-emerald-500/30 transition-all h-28 md:h-auto relative">
            <div className="w-28 h-28 md:w-full md:aspect-video flex-shrink-0 bg-gray-100 dark:bg-gray-800 relative">
              <img 
                src={getMenuItemImage(item)} 
                alt={item.name}
                className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity"
                referrerPolicy="no-referrer"
              />
              
              {idx > 0 && (
                <button 
                  onClick={() => moveMenuItem(idx, 'left')}
                  className="absolute left-2 top-1/2 -translate-y-1/2 p-2 bg-black/60 backdrop-blur-md rounded-full text-gray-900 dark:text-white hover:text-emerald-500 hover:bg-black/80 cursor-pointer opacity-0 group-hover:opacity-100 transition-all shadow-lg hidden md:flex"
                  title="Di chuyển lên trước"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              )}
              {idx < filtered.length - 1 && (
                <button 
                  onClick={() => moveMenuItem(idx, 'right')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-2 bg-black/60 backdrop-blur-md rounded-full text-gray-900 dark:text-white hover:text-emerald-500 hover:bg-black/80 cursor-pointer opacity-0 group-hover:opacity-100 transition-all shadow-lg hidden md:flex"
                  title="Di chuyển ra sau"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              )}
              
              <div className="absolute top-1 left-1 md:top-2 md:left-2">
                <span className="px-1.5 py-0.5 md:px-2 md:py-1 bg-black/60 backdrop-blur-md rounded-md text-[8px] md:text-[10px] font-mono text-gray-700 dark:text-gray-300">{item.code}</span>
              </div>
              
              <div className="absolute bottom-1 left-1 md:bottom-2 md:left-2">
                <button 
                  onClick={() => onUpdateItem({ ...item, status: item.status === 'available' ? 'out_of_stock' : 'available' })}
                  className={cn(
                    "px-1.5 py-0.5 md:px-2 md:py-1 rounded-md text-[8px] md:text-[10px] font-bold uppercase tracking-wider cursor-pointer transition-all active:scale-95",
                    item.status === 'available' ? "bg-emerald-500 text-black shadow-lg shadow-emerald-500/20 hover:bg-emerald-400" : "bg-rose-500 text-white shadow-lg shadow-rose-500/20 hover:bg-rose-400"
                  )}
                  title="Nhấn để Bật/Tắt hết hàng"
                >
                  {item.status === 'available' ? 'Đang bán' : 'Hết món'}
                </button>
              </div>
            </div>

            <div className="absolute top-2 right-2 flex md:hidden gap-1 z-10">
              <button 
                onClick={() => handleEdit(item)}
                className="p-1.5 bg-black/20 backdrop-blur-md rounded-md text-gray-900 dark:text-white hover:text-emerald-500 cursor-pointer border border-black/10 dark:border-white/10"
              ><Edit2 className="w-3 h-3" /></button>
              <button 
                onClick={() => onDeleteItem(item.id)}
                className="p-1.5 bg-black/20 backdrop-blur-md rounded-md text-gray-900 dark:text-white hover:text-rose-500 cursor-pointer border border-black/10 dark:border-white/10"
              ><Trash2 className="w-3 h-3" /></button>
            </div>
            
            <div className="absolute top-2 right-2 hidden md:flex gap-2 z-10">
              <button 
                onClick={() => handleEdit(item)}
                className="p-2 bg-black/60 backdrop-blur-md rounded-lg text-gray-900 dark:text-white hover:text-emerald-500 cursor-pointer"
              ><Edit2 className="w-4 h-4" /></button>
              <button 
                onClick={() => onDeleteItem(item.id)}
                className="p-2 bg-black/60 backdrop-blur-md rounded-lg text-gray-900 dark:text-white hover:text-rose-500 cursor-pointer"
              ><Trash2 className="w-4 h-4" /></button>
            </div>

            <div className="p-3 md:p-4 flex flex-col justify-between flex-1 min-w-0">
              <div className="pr-12 md:pr-0">
                <h4 className="font-bold text-gray-900 dark:text-white truncate text-sm md:text-base leading-tight md:leading-normal mb-0.5 md:mb-0">{item.name}</h4>
                <p className="text-[10px] md:text-xs text-gray-500">{item.category}</p>
              </div>
              <div className="flex justify-between items-end mt-1 md:mt-0">
                <div>
                  <p className="text-[9px] md:text-[10px] text-gray-500 uppercase hidden md:block">Giá bán</p>
                  {isQuickUpdate ? (
                    <CurrencyInput 
                      className="w-full max-w-[90px] md:max-w-full bg-black/10 dark:bg-white/10 border border-emerald-500/50 rounded-md md:rounded-lg py-1 px-1.5 md:px-2 text-xs md:text-sm font-mono font-bold text-emerald-600 dark:text-emerald-500 focus:outline-none"
                      value={quickPrices[item.id] || 0}
                      onChange={(val) => setQuickPrices({...quickPrices, [item.id]: Number(val)})}
                    />
                  ) : (
                    <p className="text-sm md:text-lg font-mono font-bold text-emerald-600 dark:text-emerald-500">{item.price.toLocaleString()}đ</p>
                  )}
                </div>
                <div className="text-right">
                  <p className="text-[9px] md:text-[10px] text-gray-500 uppercase hidden md:block">Tồn kho</p>
                  <p className="text-xs md:text-sm font-mono text-gray-600 dark:text-gray-400">
                    {Number(item.stock || 0).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })} {item.unit}
                  </p>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-2xl rounded-3xl overflow-hidden border border-black/10 dark:border-white/10 shadow-2xl flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-black/5 dark:border-white/5 flex justify-between items-center">
              <h3 className="text-xl font-bold text-gray-900 dark:text-white">{editingItem ? 'Chỉnh sửa món' : 'Thêm món mới'}</h3>
              <button 
                onClick={() => {
                  setShowAdd(false);
                  setEditingItem(null);
                }} 
                className="text-gray-500 hover:text-gray-900 dark:hover:text-white"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="flex border-b border-black/5 dark:border-white/5">
              {[
                { id: 'general', label: 'Thông tin chung', icon: Info },
                { id: 'recipe', label: 'Thành phần', icon: Layers },
                { id: 'addons', label: 'Món thêm', icon: ListPlus }
              ].map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={cn(
                    "flex-1 py-4 flex items-center justify-center gap-2 text-sm font-bold transition-all border-b-2",
                    activeTab === tab.id ? "border-emerald-500 text-emerald-600 dark:text-emerald-500 bg-emerald-500/5" : "border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white"
                  )}
                >
                  <tab.icon className="w-4 h-4" /> {tab.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-8 space-y-6 custom-scrollbar">
              {activeTab === 'general' && (
                <div className="space-y-4">
                  <div className="flex flex-col items-center gap-4 p-6 bg-black/5 dark:bg-white/5 border border-dashed border-black/10 dark:border-white/10 rounded-2xl">
                    <div className="w-40 h-24 bg-gray-100 dark:bg-gray-800 rounded-xl overflow-hidden border border-black/10 dark:border-white/10 relative group">
                      <img 
                        src={newItem.image || getMenuItemImage({ name: newItem.name, category: newItem.category, id: editingItem?.id })} 
                        alt="Preview" 
                        className="w-full h-full object-cover" 
                      />
                      {!newItem.image && (
                        <div className="absolute bottom-1 right-1 bg-black/60 backdrop-blur-sm text-[9px] text-white px-1.5 py-0.5 rounded font-medium">
                          Ảnh tự động
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="px-4 py-2 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-lg text-xs font-bold hover:bg-black/10 dark:hover:bg-white/10 transition-all cursor-pointer">
                        <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
                        {newItem.image ? 'Thay đổi ảnh' : 'Tải ảnh riêng'}
                      </label>
                      {newItem.image && (
                        <button
                          type="button"
                          onClick={() => setNewItem({ ...newItem, image: '' })}
                          className="px-3 py-2 border border-rose-500/20 text-rose-500 hover:bg-rose-500/10 rounded-lg text-xs font-semibold transition-all cursor-pointer"
                        >
                          Dùng ảnh tự động
                        </button>
                      )}
                    </div>
                    <p className="text-[10px] text-gray-500">Món sẽ tự động có ảnh món ăn hấp dẫn nếu không tải ảnh riêng.</p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="col-span-1 md:col-span-2">
                      <label className="text-xs text-gray-500 uppercase font-bold mb-1 block">Tên món</label>
                      <input 
                        type="text" 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                        value={newItem.name}
                        onChange={(e) => setNewItem({...newItem, name: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 uppercase font-bold mb-1 block">Nhóm thực đơn</label>
                      <div className="flex gap-2">
                        <select 
                          className="flex-1 bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                          value={newItem.category || ''}
                          onChange={(e) => setNewItem({...newItem, category: e.target.value})}
                        >
                          {categories.filter(c => c !== 'Tất cả').length === 0 ? (
                            <option value="" className="bg-white dark:bg-[#1a1b1e] text-gray-500">-- Bấm nút (+) bên cạnh để tạo nhóm món --</option>
                          ) : (
                            <>
                              {!newItem.category && (
                                <option value="" className="bg-white dark:bg-[#1a1b1e] text-gray-500">-- Chọn nhóm thực đơn --</option>
                              )}
                              {categories.filter(c => c !== 'Tất cả').map(c => (
                                <option key={c} value={c} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">{c}</option>
                              ))}
                            </>
                          )}
                        </select>
                        <button 
                          onClick={() => setShowAddCat(true)}
                          className="p-3 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl text-emerald-600 dark:text-emerald-500 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                        >
                          <Plus className="w-5 h-5" />
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 uppercase font-bold mb-1 block">Đơn vị tính</label>
                      <input 
                        type="text" 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                        value={newItem.unit}
                        onChange={(e) => setNewItem({...newItem, unit: e.target.value})}
                        placeholder="Đĩa, Ly, Lon..."
                      />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 uppercase font-bold mb-1 block">Giá bán</label>
                      <CurrencyInput 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                        value={newItem.price}
                        onChange={(val) => setNewItem({...newItem, price: Number(val)})}
                      />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 uppercase font-bold mb-1 block">Giá vốn {newItem.recipe && newItem.recipe.length > 0 && '(Tự động tính)'}</label>
                      <CurrencyInput 
                        className={cn("w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50", newItem.recipe && newItem.recipe.length > 0 && "opacity-60")}
                        value={newItem.costPrice}
                        onChange={(val) => setNewItem({...newItem, costPrice: Number(val)})}
                        readOnly={newItem.recipe && newItem.recipe.length > 0}
                      />
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'recipe' && (
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <p className="text-sm text-gray-600 dark:text-gray-400 italic">Định lượng các thành phần để tự động trừ kho khi bán.</p>
                    <button 
                      onClick={addRecipeItem}
                      className="text-xs text-emerald-600 dark:text-emerald-500 flex items-center gap-1 hover:underline"
                    >
                      <Plus className="w-3 h-3" /> Thêm thành phần
                    </button>
                  </div>
                  <div className="space-y-3">
                    {newItem.recipe?.map((r, idx) => (
                      <div key={idx} className="flex gap-3 items-end">
                        <div className="flex-1 relative">
                          <label className="text-[10px] text-gray-500 uppercase mb-1 block">Tên nguyên liệu</label>
                          <select 
                            className="w-full bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-lg py-2 px-3 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                            value={r.ingredientId}
                            onChange={(e) => {
                              const selected = menu.find(m => m.id === e.target.value);
                              if (selected) {
                                const recipe = [...(newItem.recipe || [])];
                                recipe[idx] = {
                                  ingredientId: selected.id,
                                  name: selected.name,
                                  quantity: recipe[idx].quantity,
                                  unit: selected.unit
                                };
                                const newCostPrice = calculateCostPrice(recipe);
                                setNewItem({...newItem, recipe, costPrice: newCostPrice});
                              }
                            }}
                          >
                            <option value="" className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">-- Chọn nguyên liệu --</option>
                            {inventoryItems.map(m => (
                              <option key={m.id} value={m.id} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                                {m.code ? `${m.code} - ` : ''}{m.name}
                              </option>
                            ))}
                            {/* Fallback nếu nguyên liệu hiện tại chưa có trong danh sách inventoryItems */}
                            {r.ingredientId && !inventoryItems.some(m => m.id === r.ingredientId) && (() => {
                              const orphan = menu.find(m => m.id === r.ingredientId);
                              return orphan ? (
                                <option key={orphan.id} value={orphan.id} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                                  {orphan.code ? `${orphan.code} - ` : ''}{orphan.name}
                                </option>
                              ) : (
                                <option key={r.ingredientId} value={r.ingredientId} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                                  {r.name || r.ingredientId}
                                </option>
                              );
                            })()}
                          </select>
                        </div>
                        <div className="w-24">
                          <label className="text-[10px] text-gray-500 uppercase mb-1 block">Số lượng</label>
                          <QuantityInput 
                            className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-lg py-2 px-3 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                            value={r.quantity}
                            onChange={(val) => {
                              const recipe = [...(newItem.recipe || [])];
                              recipe[idx].quantity = val;
                              const newCostPrice = calculateCostPrice(recipe);
                              setNewItem({...newItem, recipe, costPrice: newCostPrice});
                            }}
                          />
                        </div>
                        <div className="w-20">
                          <label className="text-[10px] text-gray-500 uppercase mb-1 block">Đơn vị</label>
                          <input 
                            type="text" 
                            readOnly
                            className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-lg py-2 px-3 text-sm text-gray-500"
                            value={r.unit}
                          />
                        </div>
                        <button 
                          onClick={() => {
                            const recipe = (newItem.recipe || []).filter((_, i) => i !== idx);
                            const newCostPrice = calculateCostPrice(recipe);
                            setNewItem({...newItem, recipe, costPrice: recipe.length ? newCostPrice : newItem.costPrice});
                          }}
                          className="p-2 text-rose-600 dark:text-rose-500 hover:bg-rose-500/10 rounded-lg"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'addons' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-2">
                    <div>
                      <p className="text-sm text-gray-600 dark:text-gray-400 italic">Món ăn kèm bắt buộc liên kết với mặt hàng trong Kho hàng để kiểm soát số lượng tồn và trừ kho tự động khi bán.</p>
                    </div>
                    <button 
                      type="button"
                      onClick={addAddOn}
                      className="text-xs font-bold text-emerald-600 dark:text-emerald-500 flex items-center gap-1 hover:underline cursor-pointer self-start sm:self-auto"
                    >
                      <Plus className="w-3.5 h-3.5" /> Thêm món kèm
                    </button>
                  </div>

                  {inventoryItems.length === 0 ? (
                    <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-700 dark:text-amber-400 text-xs">
                      ⚠️ Chưa có mặt hàng nào trong kho. Vui lòng vào mục <strong>Kho hàng</strong> để tạo các mặt hàng (VD: Bánh mì, Bánh mướt, Trân châu...) trước khi chọn làm món ăn kèm.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {(!newItem.addOns || newItem.addOns.length === 0) && (
                        <div className="text-center py-8 text-gray-400 text-xs border border-dashed border-black/10 dark:border-white/10 rounded-xl">
                          Chưa có món ăn kèm nào cho món này. Nhấn "Thêm món kèm" để chọn từ kho hàng.
                        </div>
                      )}
                      {newItem.addOns?.map((addon, idx) => {
                        const selectedInv = inventoryItems.find(i => i.id === addon.inventoryItemId) || 
                          inventoryItems.find(i => i.name.toLowerCase().trim() === addon.name.toLowerCase().trim());
                        return (
                          <div key={addon.id || idx} className="flex flex-col md:flex-row gap-2.5 md:gap-3 md:items-end p-3 rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02]">
                            <div className="flex-1 min-w-0">
                              <label className="text-[10px] text-gray-500 uppercase font-bold mb-1 block">
                                Món ăn kèm (Từ Kho hàng) <span className="text-rose-500">*</span>
                              </label>
                              <select
                                className="w-full bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-lg py-2 px-3 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500"
                                value={addon.inventoryItemId || selectedInv?.id || ''}
                                onChange={(e) => {
                                  const inv = inventoryItems.find(i => i.id === e.target.value);
                                  const addOns = [...(newItem.addOns || [])];
                                  if (inv) {
                                    addOns[idx] = {
                                      ...addOns[idx],
                                      inventoryItemId: inv.id,
                                      name: inv.name,
                                      unit: inv.unit,
                                      costPrice: inv.costPrice || 0,
                                      quantity: addOns[idx].quantity || 1
                                    };
                                  } else {
                                    addOns[idx] = {
                                      ...addOns[idx],
                                      inventoryItemId: '',
                                      name: '',
                                      unit: 'cái',
                                      costPrice: 0
                                    };
                                  }
                                  setNewItem({ ...newItem, addOns });
                                }}
                              >
                                <option value="">-- Chọn mặt hàng từ kho --</option>
                                {inventoryItems.map(inv => (
                                  <option key={inv.id} value={inv.id}>
                                    {inv.code} - {inv.name} (Tồn: {Number(inv.stock || 0).toLocaleString('vi-VN')} {inv.unit})
                                  </option>
                                ))}
                              </select>
                              {selectedInv && (
                                <div className="text-[10px] text-gray-500 mt-1 flex items-center justify-between">
                                  <span>Đơn giá kho: {(selectedInv.costPrice || 0).toLocaleString('vi-VN')}đ/{selectedInv.unit || 'đv'}</span>
                                  <span className="font-semibold text-rose-600 dark:text-rose-400">
                                    Vốn: ~{Math.round((selectedInv.costPrice || 0) * (addon.quantity ?? 1)).toLocaleString('vi-VN')}đ / suất
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="w-full md:w-32">
                              <label className="text-[10px] text-gray-500 uppercase font-bold mb-1 block">
                                SL trừ kho / suất
                              </label>
                              <div className="flex items-center gap-1">
                                <QuantityInput
                                  min={0.001}
                                  className="w-full bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-lg py-2 px-2.5 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500 text-right font-mono"
                                  value={addon.quantity ?? 1}
                                  onChange={(val) => {
                                    const addOns = [...(newItem.addOns || [])];
                                    addOns[idx] = { ...addOns[idx], quantity: val };
                                    setNewItem({ ...newItem, addOns });
                                  }}
                                />
                                <span className="text-xs text-gray-500 font-medium whitespace-nowrap min-w-[32px]">
                                  {addon.unit || selectedInv?.unit || 'cái'}
                                </span>
                              </div>
                            </div>

                            <div className="w-full md:w-36">
                              <label className="text-[10px] text-gray-500 uppercase font-bold mb-1 block">
                                Giá bán cộng (+đ)
                              </label>
                              <CurrencyInput 
                                className="w-full bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-lg py-2 px-3 text-sm font-mono font-bold text-emerald-600 dark:text-emerald-500 focus:outline-none focus:border-emerald-500 text-right"
                                value={addon.price}
                                onChange={(val) => {
                                  const addOns = [...(newItem.addOns || [])];
                                  addOns[idx] = { ...addOns[idx], price: Number(val) };
                                  setNewItem({...newItem, addOns});
                                }}
                              />
                            </div>

                            <button 
                              type="button"
                              onClick={() => {
                                const addOns = (newItem.addOns || []).filter((_, i) => i !== idx);
                                setNewItem({...newItem, addOns});
                              }}
                              className="p-2 text-rose-600 dark:text-rose-500 hover:bg-rose-500/10 rounded-lg self-end md:self-auto cursor-pointer"
                              title="Xóa món kèm"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="p-6 border-t border-black/5 dark:border-white/5 flex gap-3">
              <button 
                onClick={() => {
                  setShowAdd(false);
                  setEditingItem(null);
                }}
                className="flex-1 py-3 rounded-xl border border-black/10 dark:border-white/10 text-gray-600 dark:text-gray-400 font-bold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                Hủy
              </button>
              <button 
                onClick={handleSave}
                className="flex-1 py-3 rounded-xl bg-emerald-500 text-white font-bold hover:bg-emerald-400 cursor-pointer"
              >
                {editingItem ? 'Cập nhật' : 'Lưu mặt hàng'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddCat && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-sm rounded-3xl p-8 border border-black/10 dark:border-white/10 shadow-2xl space-y-6">
            <h3 className="text-xl font-bold text-gray-900 dark:text-white">Thêm nhóm hàng mới</h3>
            <input 
              type="text" 
              className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
              placeholder="Tên nhóm (VD: Lẩu, Nướng...)"
              value={newCat}
              onChange={(e) => setNewCat(e.target.value)}
            />
            <div className="flex gap-3">
              <button 
                onClick={() => setShowAddCat(false)}
                className="flex-1 py-3 rounded-xl border border-black/10 dark:border-white/10 text-gray-600 dark:text-gray-400 font-bold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                Hủy
              </button>
              <button 
                onClick={() => {
                  if (newCat) {
                    onAddCategory(newCat);
                    setNewItem({...newItem, category: newCat});
                    setNewCat('');
                    setShowAddCat(false);
                  }
                }}
                className="flex-1 py-3 rounded-xl bg-emerald-500 text-white font-bold hover:bg-emerald-400 cursor-pointer"
              >
                Thêm nhóm
              </button>
            </div>
          </div>
        </div>
      )}

      {editingCategory && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-sm rounded-3xl p-6 md:p-8 border border-black/10 dark:border-white/10 shadow-2xl space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-gray-900 dark:text-white">
                <Edit2 className="w-5 h-5 text-emerald-500" />
                <h3 className="text-lg font-bold">Sửa tên nhóm món</h3>
              </div>
              <button 
                onClick={() => setEditingCategory(null)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="text-xs text-gray-500 uppercase font-bold block">Tên nhóm món mới</label>
              <input 
                type="text" 
                className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl py-3 px-4 text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
                placeholder="Nhập tên nhóm món..."
                value={editingCategoryName}
                onChange={(e) => {
                  setEditingCategoryName(e.target.value);
                  if (editingCategoryError) setEditingCategoryError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveRenameCategory();
                  if (e.key === 'Escape') setEditingCategory(null);
                }}
                autoFocus
              />
              {editingCategoryError && (
                <p className="text-xs text-rose-500 font-medium">{editingCategoryError}</p>
              )}
              <p className="text-[11px] text-gray-500 dark:text-gray-400">
                * Tất cả món ăn thuộc nhóm <span className="font-semibold text-gray-700 dark:text-gray-300">"{editingCategory}"</span> sẽ tự động chuyển sang tên nhóm mới.
              </p>
            </div>

            <div className="flex gap-3 pt-2">
              <button 
                onClick={() => setEditingCategory(null)}
                className="flex-1 py-3 rounded-xl border border-black/10 dark:border-white/10 text-gray-600 dark:text-gray-400 font-bold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer text-sm"
              >
                Hủy
              </button>
              <button 
                onClick={handleSaveRenameCategory}
                className="flex-1 py-3 rounded-xl bg-emerald-500 text-white font-bold hover:bg-emerald-400 cursor-pointer text-sm shadow-lg shadow-emerald-500/20"
              >
                Lưu thay đổi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal hiển thị tiến trình khi nhập Excel */}
      {isImporting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-[#1a1b1e] border border-black/10 dark:border-white/10 rounded-2xl p-6 max-w-md w-full shadow-2xl text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center mx-auto">
              <Loader2 className="w-7 h-7 animate-spin" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">Đang nhập dữ liệu từ Excel</h3>
              <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium mt-1">
                {importProgress?.phase || 'Đang lưu dữ liệu an toàn vào cơ sở dữ liệu hệ thống. Vui lòng không đóng trang web hoặc chuyển trang.'}
              </p>
            </div>
            {importProgress && (
              <div className="space-y-2 pt-2">
                <div className="flex justify-between text-xs text-gray-600 dark:text-gray-400 font-semibold">
                  <span className="truncate max-w-[200px] text-left">{importProgress.phase ? 'Tiến độ' : 'Tiến độ lưu'}</span>
                  <span>{importProgress.current} / {importProgress.total} ({Math.round((importProgress.current / (importProgress.total || 1)) * 100)}%)</span>
                </div>
                <div className="w-full bg-black/10 dark:bg-white/10 h-2.5 rounded-full overflow-hidden">
                  <div 
                    className="bg-emerald-500 h-full transition-all duration-200 rounded-full"
                    style={{ width: `${Math.round((importProgress.current / (importProgress.total || 1)) * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
