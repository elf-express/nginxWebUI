package com.cym.service;

import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;

@Component
public class BakService {
	@Inject
	SqlHelper sqlHelper;

	public Page<Bak> getList(Page page) {
		return sqlHelper.findPage(new ConditionAndWrapper(), new Sort(Bak::getTime, Direction.DESC), page, Bak.class);
	}

	public List<BakSub> getSubList(String id) {
		return sqlHelper.findListByQuery(new ConditionAndWrapper().eq(BakSub::getBakId, id), BakSub.class);
	}

	/**
	 * 順序同 {@link #getSubList}，讀不完整就丟例外：有一筆轉換失敗時查詢只會回短清單，所以再比一次筆數。
	 * 兩次查詢之間剛好有新增或刪除時也會丟例外。
	 */
	public List<BakSub> readSubsStrict(String id) {
		List<BakSub> subs = getSubList(id);
		Long count = sqlHelper.findCountByQuery(new ConditionAndWrapper().eq(BakSub::getBakId, id), BakSub.class);
		if (count != subs.size()) {
			throw new IllegalStateException("Read " + subs.size() + " of " + count + " files of backup " + id);
		}
		return subs;
	}

	/** 找不到回 null；資料還在卻讀不出來就丟例外 */
	public Bak readBakStrict(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);
		if (bak == null && sqlHelper.findCountByQuery(new ConditionAndWrapper().eq(Bak::getId, id), Bak.class) != 0) {
			throw new IllegalStateException("Backup " + id + " exists but cannot be read");
		}
		return bak;
	}

	public String saveSnapshot(String mainContent, List<String[]> subs) {
		Bak bak = new Bak();
		bak.setTime(LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")));
		bak.setContent(mainContent);
		try {
			sqlHelper.insert(bak);
			for (String[] file : subs) {
				BakSub sub = new BakSub();
				sub.setBakId(bak.getId());
				sub.setName(file[0]);
				sub.setContent(file[1]);
				sqlHelper.insert(sub);
			}
			return bak.getId();
		} catch (RuntimeException ex) {
			if (bak.getId() != null) {
				del(bak.getId());
			}
			throw ex;
		}
	}

	public void del(String id) {
		sqlHelper.deleteById(id, Bak.class);
		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq(BakSub::getBakId, id), BakSub.class);
	}

	public void delAll() {
		sqlHelper.deleteByQuery(new ConditionAndWrapper(), Bak.class);
		sqlHelper.deleteByQuery(new ConditionAndWrapper(), BakSub.class);
	}

	public Bak getPre(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);
		Bak pre = sqlHelper.findOneByQuery(new ConditionAndWrapper().lt(Bak::getTime, bak.getTime()), new Sort(Bak::getTime, Direction.DESC), Bak.class);

		return pre;
	}

}
