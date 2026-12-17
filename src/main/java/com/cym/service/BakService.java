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
