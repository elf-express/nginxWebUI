package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import cn.hutool.core.util.ReflectUtil;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.testsupport.InMemorySqlHelper;

/** 儲存憑證時只清掉（或換掉）它自己的 DNS 驗證紀錄，別張憑證的不動（A-5.6）。 */
class CertServiceCertCodeTest {
	/** 用值比對：InMemorySqlHelper 存的是同一個物件，留參照的話被改掉也看不出來 */
	private record Code(String id, String domain, String type, String value) {
	}

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final CertService certService = new CertService();
	private Cert saved;
	private Cert other;
	private Code otherCode;

	@BeforeEach
	void setUp() {
		ReflectUtil.setFieldValue(certService, "sqlHelper", sql);
		saved = insertCert("saved.example.com");
		other = insertCert("other.example.com");
		insertCode(saved, "_acme-challenge.saved.example.com", "TXT", "saved-1");
		insertCode(saved, "_acme-challenge.www.saved.example.com", "CNAME", "saved-2");
		String id = insertCode(other, "_acme-challenge.other.example.com", "NS", "other-1");
		otherCode = new Code(id, "_acme-challenge.other.example.com", "NS", "other-1");
		assertEquals(2, codesOf(saved).size());
		assertEquals(List.of(otherCode), codesOf(other));
	}

	private Cert insertCert(String domain) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		sql.insert(cert);
		return cert;
	}

	private String insertCode(Cert cert, String domain, String type, String value) {
		CertCode code = new CertCode();
		code.setCertId(cert.getId());
		code.setDomain(domain);
		code.setType(type);
		code.setValue(value);
		return sql.insert(code);
	}

	/** 直接讀整張表再依 certId 分，不經 getCertCodes */
	private List<Code> codesOf(Cert cert) {
		return sql.findAll(CertCode.class).stream()
				.filter(code -> cert.getId().equals(code.getCertId()))
				.map(code -> new Code(code.getId(), code.getDomain(), code.getType(), code.getValue()))
				.toList();
	}

	@Test
	void savingCertClearsOnlyItsOwnCodes() {
		certService.insertOrUpdate(saved, null, null, null);

		assertEquals(0, codesOf(saved).size());
		assertEquals(List.of(otherCode), codesOf(other));
		assertEquals(1, sql.findAll(CertCode.class).size());
	}

	@Test
	void savingCertReplacesItsCodes() {
		certService.insertOrUpdate(saved, new String[] { "_acme-challenge.new.example.com" }, new String[] { "TXT" },
				new String[] { "new-1" });

		List<Code> codes = codesOf(saved);
		assertEquals(1, codes.size());
		assertEquals("_acme-challenge.new.example.com", codes.get(0).domain());
		assertEquals("TXT", codes.get(0).type());
		assertEquals("new-1", codes.get(0).value());
		assertEquals(List.of(otherCode), codesOf(other));
		assertEquals(2, sql.findAll(CertCode.class).size());
	}
}
