import type { WordId } from '@sign/recognizer-contract';

export interface WordDetailInfo {
  id: WordId;
  vi: string;
  group: string;
  handshape: string;
  location: string;
  movement: string;
  facial: string;
  exampleSentence: string;
  notes: string;
}

export const WORD_DETAILS_MAP: Record<WordId, WordDetailInfo> = {
  xin_chao: {
    id: 'xin_chao',
    vi: 'Xin chào',
    group: 'chao_hoi',
    handshape: 'Bàn tay phải mở thẳng, các ngón khép gọn, lòng bàn tay hướng chếch trước.',
    location: 'Ngang tầm thái dương hoặc cạnh trán bên phải.',
    movement: 'Đưa bàn tay mở lên ngang cạnh thái dương phải rồi hạ nhẹ xuống.',
    facial: 'Ánh mắt thân thiện nhìn thẳng, miệng mở khẩu hình "Chào".',
    exampleSentence: 'Xin chào, rất vui được gặp bạn.',
    notes: 'Đối chiếu video mẫu dùng chung trên QIPEDC (mã W00489).',
  },
  cam_on: {
    id: 'cam_on',
    vi: 'Cảm ơn',
    group: 'chao_hoi',
    handshape: 'Bàn tay mở phẳng, các ngón khép tự nhiên.',
    location: 'Đầu các ngón tay chạm nhẹ vào cằm hoặc môi dưới.',
    movement: 'Đưa bàn tay từ cằm hướng nhẹ ra phía trước về phía người đối diện.',
    facial: 'Khuôn mặt biểu lộ sự chân thành, hơi cúi đầu nhẹ để tỏ lòng biết ơn.',
    exampleSentence: 'Cảm ơn bạn đã giúp đỡ tôi.',
    notes: 'Cử chỉ biểu thị sự tri ân lịch sự trong giao tiếp hàng ngày.',
  },
  xin_loi: {
    id: 'xin_loi',
    vi: 'Xin lỗi',
    group: 'chao_hoi',
    handshape: 'Hai bàn tay mở phẳng, lòng bàn tay úp chồng nhẹ lên nhau.',
    location: 'Trước ngực.',
    movement: 'Đưa hai bàn tay xoa nhẹ qua lại lên nhau ở vị trí trước ngực.',
    facial: 'Nét mặt biểu lộ sự áy náy, chân thành, miệng mở khẩu hình "Xin lỗi".',
    exampleSentence: 'Xin lỗi, tôi không cố ý làm vậy.',
    notes: 'Đối chiếu video mẫu dùng chung trên QIPEDC (mã W03990).',
  },
  toi: {
    id: 'toi',
    vi: 'Tôi',
    group: 'co_ban',
    handshape: 'Ngón tay trỏ duỗi thẳng, các ngón còn lại nắm lại vào lòng bàn tay.',
    location: 'Vị trí trung tâm ngực.',
    movement: 'Đầu ngón trỏ chỉ nhẹ vào chính giữa ngực của mình.',
    facial: 'Nét mặt tự nhiên, ánh mắt nhìn thẳng người đối thoại.',
    exampleSentence: 'Tôi muốn học ký hiệu.',
    notes: 'Đại từ nhân xưng ngôi thứ nhất, dùng rất thường xuyên để chỉ bản thân.',
  },
  cho: {
    id: 'cho',
    vi: 'Cho',
    group: 'co_ban',
    handshape: 'Nguyên mẫu tham chiếu theo bộ video vsl-v2 (đang đối chiếu Sổ nguồn).',
    location: 'Khoảng không gian trước ngực (đang đối chiếu Sổ nguồn).',
    movement: 'Chuyển động bàn tay theo video tham chiếu vsl-v2 (đang đối chiếu Sổ nguồn).',
    facial: 'Ánh mắt hướng về người đối diện, khẩu hình rõ chữ "Cho".',
    exampleSentence: 'Cho tôi mua một chai nước.',
    notes: 'Nguyên mẫu tham chiếu từ vsl-v2 (80 clip), đang đối chiếu Sổ nguồn QIPEDC Miền Nam.',
  },
  co: {
    id: 'co',
    vi: 'Có',
    group: 'co_ban',
    handshape: 'Bàn tay nắm lại thành nắm đấm, ngón cái duỗi thẳng hướng lên (hoặc gật nắm tay).',
    location: 'Trước ngực hoặc ngang tầm vai.',
    movement: 'Gật cổ tay dứt khoát từ trên xuống dưới 1-2 lần.',
    facial: 'Đầu gật nhẹ đồng thuận, nét mặt khẳng định.',
    exampleSentence: 'Tôi có mang theo nước.',
    notes: 'Dùng để đồng ý, xác nhận hoặc biểu thị sự sở hữu.',
  },
  khong_can: {
    id: 'khong_can',
    vi: 'Không cần',
    group: 'co_ban',
    handshape: 'Nguyên mẫu tham chiếu theo bộ video vsl-v2 (đang đối chiếu Sổ nguồn).',
    location: 'Ngang trước ngực hoặc trước mặt (đang đối chiếu Sổ nguồn).',
    movement: 'Chuyển động tay thể hiện sự từ chối lịch sự theo video tham chiếu vsl-v2.',
    facial: 'Lắc đầu nhẹ, nét mặt lịch sự, khẩu hình "Không cần".',
    exampleSentence: 'Tôi không cần đâu, cảm ơn.',
    notes: 'Nguyên mẫu tham chiếu từ vsl-v2 (58 clip), đang đối chiếu Sổ nguồn QIPEDC Miền Nam.',
  },
  muon: {
    id: 'muon',
    vi: 'Muốn',
    group: 'co_ban',
    handshape: 'Bàn tay phải mở thẳng ở cổ rồi nắm 4 ngón, dựng ngón cái lên khi kéo xuống ngực.',
    location: 'Từ vùng cổ họng kéo dọc xuống giữa ngực trên.',
    movement: 'Đặt bàn tay mở ở cổ, vuốt dọc xuống ngực đồng thời khép thành dáng giơ ngón cái rồi hạ xuống.',
    facial: 'Ánh mắt tập trung, thể hiện sự mong muốn, khẩu hình "Muốn".',
    exampleSentence: 'Tôi muốn ăn cơm.',
    notes: 'Đối chiếu video mẫu Kí hiệu Miền Nam trên QIPEDC (mã W02221N).',
  },
  an: {
    id: 'an',
    vi: 'Ăn',
    group: 'an_uong',
    handshape: 'Các đầu ngón tay chụm lại với nhau giống như đang cầm nắm thức ăn.',
    location: 'Trước miệng.',
    movement: 'Đưa đầu các ngón tay chạm nhẹ vào môi 1-2 lần.',
    facial: 'Môi khẽ mở tự nhiên theo cử động đưa thức ăn vào miệng.',
    exampleSentence: 'Tôi muốn ăn bánh mì.',
    notes: 'Cử chỉ mang tính tượng hình rất cao, dễ nhớ cho người mới bắt đầu.',
  },
  uong: {
    id: 'uong',
    vi: 'Uống',
    group: 'an_uong',
    handshape: 'Bàn tay khum lại hình chữ C giống như đang cầm một chiếc cốc.',
    location: 'Gần khóe miệng.',
    movement: 'Nghiêng bàn tay đưa lên miệng như động tác dốc cốc nước uống.',
    facial: 'Miệng hé mở nhẹ giống như đang uống nước.',
    exampleSentence: 'Cho tôi xin một cốc nước uống.',
    notes: 'Mô phỏng hành động cầm ly uống nước thường ngày.',
  },
  nuoc: {
    id: 'nuoc',
    vi: 'Nước',
    group: 'an_uong',
    handshape: 'Ngón trỏ và ngón giữa duỗi thẳng, ngón cái giữ các ngón còn lại (hình chữ W hoặc tay vẫy sóng).',
    location: 'Gần cằm hoặc ngang ngực.',
    movement: 'Đầu ngón tay gõ nhẹ vào cằm hoặc lượn sóng nhẹ về phía trước.',
    facial: 'Nét mặt tự nhiên, khẩu hình nói "Nước".',
    exampleSentence: 'Tôi muốn mua chai nước suối.',
    notes: 'Danh từ chỉ thức uống thiết yếu trong đời sống.',
  },
  mua: {
    id: 'mua',
    vi: 'Mua',
    group: 'mua_ban',
    handshape: 'Bàn tay trái ngửa phẳng làm mặt bàn, bàn tay phải nắm tiền đưa ra.',
    location: 'Trước bụng hoặc ngang ngực.',
    movement: 'Tay phải đưa từ ngực mình đặt tới lòng bàn tay trái rồi trượt nhẹ ra trước.',
    facial: 'Ánh mắt hướng tới người bán hàng, miệng mỉm cười giao tiếp.',
    exampleSentence: 'Tôi muốn mua món đồ này.',
    notes: 'Cử chỉ tượng trưng cho việc trao đổi tiền lấy hàng hóa.',
  },
  can: {
    id: 'can',
    vi: 'Cần',
    group: 'co_ban',
    handshape: 'Nguyên mẫu tham chiếu theo bộ video vsl-v2 (đang đối chiếu Sổ nguồn).',
    location: 'Khoảng không gian trước ngực (đang đối chiếu Sổ nguồn).',
    movement: 'Chuyển động tay theo video tham chiếu vsl-v2 (đang đối chiếu Sổ nguồn).',
    facial: 'Ánh mắt tập trung, khẩu hình rõ chữ "Cần".',
    exampleSentence: 'Tôi cần giúp đỡ.',
    notes: 'Nguyên mẫu tham chiếu từ vsl-v2 (61 clip), đang đối chiếu Sổ nguồn QIPEDC Miền Nam.',
  },
  pho: {
    id: 'pho',
    vi: 'Phở',
    group: 'an_uong',
    handshape: 'Nguyên mẫu tham chiếu theo bộ video vsl-v2 (đang đối chiếu Sổ nguồn).',
    location: 'Trước ngực hoặc ngang miệng (đang đối chiếu Sổ nguồn).',
    movement: 'Chuyển động tay theo video tham chiếu vsl-v2 (đang đối chiếu Sổ nguồn).',
    facial: 'Nét mặt tự nhiên, khẩu hình rõ chữ "Phở".',
    exampleSentence: 'Tôi muốn ăn phở.',
    notes: 'Nguyên mẫu tham chiếu từ vsl-v2 (57 clip), đang đối chiếu Sổ nguồn QIPEDC Miền Nam.',
  },
  dau: {
    id: 'dau',
    vi: 'Đau',
    group: 'y_te',
    handshape: 'Ngón trỏ duỗi thẳng, các ngón khác nắm chặt.',
    location: 'Gần vị trí bị đau trên cơ thể hoặc trước ngực.',
    movement: 'Đầu ngón trỏ xoay vặn nhẹ hoặc chỉ dứt khoát vào chỗ bị đau.',
    facial: 'Khuôn mặt nhăn nhó, lông mày nhíu lại thể hiện sự đau đớn khó chịu.',
    exampleSentence: 'Tôi bị đau ở vùng bụng này.',
    notes: 'Cần kết hợp chặt chẽ biểu cảm nét mặt để thể hiện mức độ đau.',
  },
  bac_si: {
    id: 'bac_si',
    vi: 'Bác sĩ',
    group: 'y_te',
    handshape: 'Ba ngón tay (trỏ, giữa, áp út) đặt vào cổ tay đối diện như tư thế bắt mạch.',
    location: 'Vị trí cổ tay trái.',
    movement: 'Các đầu ngón tay phải chạm nhẹ vào mạch cổ tay trái 2 lần.',
    facial: 'Nét mặt nghiêm túc, biểu lộ sự khẩn trương khi cần hỗ trợ y tế.',
    exampleSentence: 'Xin hãy giúp tôi gọi bác sĩ.',
    notes: 'Ký hiệu tượng trưng cho động tác bắt mạch của thầy thuốc y khoa.',
  },
  giup_do: {
    id: 'giup_do',
    vi: 'Giúp đỡ',
    group: 'y_te',
    handshape: 'Bàn tay phải mở phẳng đặt ngang vùng vai trên trái, bàn tay trái duỗi thẳng lòng hướng vào trong.',
    location: 'Từ vùng vai trái và khoảng trước ngực.',
    movement: 'Tay phải đặt ngang vùng vai trên, tay trái duỗi thẳng đưa dứt khoát về phía trước rồi hạ xuống.',
    facial: 'Ánh mắt nhìn thẳng, nét mặt nghiêm túc, khẩu hình "Giúp đỡ".',
    exampleSentence: 'Xin hãy giúp đỡ tôi với.',
    notes: 'Đối chiếu video mẫu Kí hiệu Miền Nam trên QIPEDC (mã W01497N).',
  },
  di: {
    id: 'di',
    vi: 'Đi',
    group: 'di_lai',
    handshape: 'Ngón tay trỏ phải duỗi thẳng, các ngón còn lại nắm gọn vào lòng bàn tay.',
    location: 'Phía trên ngang vai hoặc cạnh mặt bên phải.',
    movement: 'Đưa ngón trỏ giơ chếch lên phía trên và hướng ra phía trước.',
    facial: 'Ánh mắt hướng thẳng, miệng mở khẩu hình "Đi".',
    exampleSentence: 'Bây giờ chúng ta cùng đi.',
    notes: 'Đối chiếu video mẫu dùng chung trên QIPEDC (mã W01190).',
  },
  nha: {
    id: 'nha',
    vi: 'Nhà',
    group: 'di_lai',
    handshape: 'Hai bàn tay mở phẳng, đầu các ngón tay chạm vào nhau tạo hình mái nhà tam giác.',
    location: 'Trước ngực hoặc ngang tầm cằm.',
    movement: 'Hai bàn tay giữ yên hoặc mở nhẹ sang hai bên theo độ dốc mái nhà.',
    facial: 'Nét mặt ấm áp, khẩu hình rõ chữ "Nhà".',
    exampleSentence: 'Tôi muốn về nhà nghỉ ngơi.',
    notes: 'Mô phỏng hình tượng mái nhà che chở ấm cúng.',
  },
  benh_vien: {
    id: 'benh_vien',
    vi: 'Bệnh viện',
    group: 'y_te',
    handshape: 'Nguyên mẫu tham chiếu theo bộ video vsl-v2 (đang đối chiếu Sổ nguồn).',
    location: 'Vùng vai hoặc trước ngực (đang đối chiếu Sổ nguồn).',
    movement: 'Chuyển động tay theo video tham chiếu vsl-v2 (đang đối chiếu Sổ nguồn).',
    facial: 'Nét mặt nghiêm túc, khẩu hình rõ "Bệnh viện".',
    exampleSentence: 'Tôi cần đi bệnh viện.',
    notes: 'Nguyên mẫu tham chiếu từ vsl-v2 (97 clip), đang đối chiếu Sổ nguồn QIPEDC Miền Nam.',
  },
};

export interface DictionaryCatalogEntry {
  id: string;
  vi: string;
  group: string;
  handshape: string;
  location: string;
  movement: string;
  facial: string;
  exampleSentence: string;
  notes: string;
  isCoreContractWord: boolean;
}

export const DICTIONARY_GROUP_LABELS: Record<string, string> = {
  chao_hoi: 'Chào hỏi',
  giao_tiep: 'Giao tiếp',
  co_ban: 'Cơ bản',
  gia_dinh: 'Gia đình',
  an_uong: 'Ăn uống',
  mua_ban: 'Mua bán',
  y_te: 'Y tế & Sinh hoạt',
  di_lai: 'Đi lại & Địa điểm',
  cam_xuc: 'Cảm xúc & Thời gian',
};

function makeSouthVslEntry(
  id: string,
  vi: string,
  group: string,
  exampleSentence: string,
  clipCount: number
): DictionaryCatalogEntry {
  return {
    id,
    vi,
    group,
    handshape: 'Theo video mẫu VSL400 Miền Nam (đang đối chiếu Sổ nguồn mô tả chi tiết).',
    location: 'Khoảng không gian ký hiệu tự nhiên trước cơ thể (theo video mẫu VSL400).',
    movement: 'Xem video mẫu (tốc độ 1x hoặc chậm 0.5x) để tập đúng nhịp chuyển động tay.',
    facial: `Ánh mắt tự nhiên, kết hợp khẩu hình rõ chữ "${vi}".`,
    exampleSentence,
    notes: `Thuộc bộ 55 từ thuần Miền Nam (VSL400 Lâm Đồng - TP.HCM, ${clipCount} clip huấn luyện). Video mẫu tự động bật khi nạp gói video 55 từ.`,
    isCoreContractWord: false,
  };
}

export const EXTENDED_SOUTH_35_ENTRIES: readonly DictionaryCatalogEntry[] = [
  // Giao tiếp & Phản hồi (9 từ)
  makeSouthVslEntry('dong_y', 'Đồng ý', 'giao_tiep', 'Tôi đồng ý với ý kiến của bạn.', 82),
  makeSouthVslEntry('tu_choi', 'Từ chối', 'giao_tiep', 'Xin lỗi, tôi xin từ chối.', 71),
  makeSouthVslEntry('dung', 'Đúng', 'giao_tiep', 'Đúng rồi, cảm ơn bạn.', 56),
  makeSouthVslEntry('sai', 'Sai', 'giao_tiep', 'Chỗ này bị sai rồi.', 57),
  makeSouthVslEntry('nghe', 'Nghe', 'giao_tiep', 'Tôi là người khiếm thính, không nghe rõ.', 108),
  makeSouthVslEntry('noi', 'Nói', 'giao_tiep', 'Xin vui lòng nói chậm lại giúp tôi.', 72),
  makeSouthVslEntry('noi_chuyen', 'Nói chuyện', 'giao_tiep', 'Chúng ta nói chuyện một chút nhé.', 56),
  makeSouthVslEntry('chu_y', 'Chú ý', 'giao_tiep', 'Xin chú ý phía trước.', 72),
  makeSouthVslEntry('tiep_tuc', 'Tiếp tục', 'giao_tiep', 'Bạn hãy tiếp tục đi.', 71),
  // Gia đình & Xưng hô (6 từ)
  makeSouthVslEntry('bo', 'Bố', 'gia_dinh', 'Bố tôi đang ở nhà.', 73),
  makeSouthVslEntry('me', 'Mẹ', 'gia_dinh', 'Mẹ ơi, con về rồi.', 57),
  makeSouthVslEntry('anh', 'Anh', 'gia_dinh', 'Chào anh, anh khỏe không?', 84),
  makeSouthVslEntry('chi', 'Chị', 'gia_dinh', 'Chị ơi, cho em hỏi đường với.', 81),
  makeSouthVslEntry('em', 'Em', 'gia_dinh', 'Em cảm ơn rất nhiều.', 84),
  makeSouthVslEntry('co_chu', 'Cô', 'gia_dinh', 'Chào cô, cho cháu mua nước.', 77),
  // Y tế & Sinh hoạt (8 từ)
  makeSouthVslEntry('kham_benh', 'Khám bệnh', 'y_te', 'Tôi cần đi khám bệnh hôm nay.', 54),
  makeSouthVslEntry('met', 'Mệt', 'y_te', 'Tôi hơi mệt, cần nghỉ một chút.', 56),
  makeSouthVslEntry('nghi_ngoi', 'Nghỉ ngơi', 'y_te', 'Bạn hãy nghỉ ngơi cho khỏe.', 87),
  makeSouthVslEntry('ngu', 'Ngủ', 'y_te', 'Chúc bạn ngủ ngon.', 58),
  makeSouthVslEntry('thuc_day', 'Thức dậy', 'y_te', 'Sáng nay tôi thức dậy sớm.', 108),
  makeSouthVslEntry('rua_tay', 'Rửa tay', 'y_te', 'Tôi muốn đi rửa tay.', 81),
  makeSouthVslEntry('lam_viec', 'Làm việc', 'y_te', 'Hôm nay tôi đi làm việc.', 79),
  makeSouthVslEntry('xem', 'Xem', 'y_te', 'Cho tôi xem thực đơn được không?', 70),
  // Địa điểm & Di chuyển (6 từ)
  makeSouthVslEntry('truong_hoc', 'Trường học', 'di_lai', 'Tôi đang đi tới trường học.', 96),
  makeSouthVslEntry('nha_hang', 'Nhà hàng', 'di_lai', 'Nhà hàng ở gần đây không?', 64),
  makeSouthVslEntry('nha_tro', 'Nhà trọ', 'di_lai', 'Tôi đang về nhà trọ.', 64),
  makeSouthVslEntry('taxi', 'Taxi', 'di_lai', 'Xin gọi giúp tôi một chiếc taxi.', 74),
  makeSouthVslEntry('o_to', 'Ô tô', 'di_lai', 'Tôi đi bằng ô tô.', 74),
  makeSouthVslEntry('xa', 'Xa', 'di_lai', 'Chỗ đó có xa không?', 92),
  // Cảm xúc, Trạng thái & Thời gian (6 từ)
  makeSouthVslEntry('thich', 'Thích', 'cam_xuc', 'Tôi rất thích món này.', 81),
  makeSouthVslEntry('ghet', 'Ghét', 'cam_xuc', 'Tôi không thích điều đó.', 70),
  makeSouthVslEntry('khoc', 'Khóc', 'cam_xuc', 'Đừng khóc nữa, có tôi ở đây.', 86),
  makeSouthVslEntry('bay_gio', 'Bây giờ', 'cam_xuc', 'Bây giờ mấy giờ rồi?', 74),
  makeSouthVslEntry('nhanh', 'Nhanh', 'cam_xuc', 'Xin đi nhanh một chút giúp tôi.', 64),
  makeSouthVslEntry('dien_thoai', 'Điện thoại', 'cam_xuc', 'Cho tôi mượn điện thoại một chút.', 57),
];

export const DICTIONARY_CATALOG: readonly DictionaryCatalogEntry[] = [
  ...Object.values(WORD_DETAILS_MAP).map((w) => ({
    ...w,
    isCoreContractWord: true,
  })),
  ...EXTENDED_SOUTH_35_ENTRIES,
];

const DICTIONARY_CATALOG_BY_ID: Record<string, DictionaryCatalogEntry> = Object.fromEntries(
  DICTIONARY_CATALOG.map((item) => [item.id, item])
);

export function getDictionaryWordDetail(wordId: string): DictionaryCatalogEntry | undefined {
  return DICTIONARY_CATALOG_BY_ID[wordId];
}
