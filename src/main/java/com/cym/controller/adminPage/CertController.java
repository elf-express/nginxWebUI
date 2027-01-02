package com.cym.controller.adminPage;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.DownloadedFile;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.CertView;
import com.cym.ext.HaConfig;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.service.CertService;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.BaseController;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.SystemTool;
import com.cym.utils.TimeExeUtils;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/cert")
public class CertController extends BaseController {
	@Inject
	SettingService settingService;
	@Inject
	CertService certService;
	@Inject
	UploadTicketService uploadTicketService;
	@Inject
	TimeExeUtils timeExeUtils;
	@Inject
	ConfController confController;
	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	HaAppliedConf haAppliedConf;

	Logger logger = LoggerFactory.getLogger(this.getClass());

	private final AtomicBoolean isInApply = new AtomicBoolean();
	private static final Pattern DOMAIN_LABEL = Pattern.compile("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?");
	static final long PEM_MAX_BYTES = 1_048_576L;
	// 標籤用單一字元類別比對，內容再長也不會遞迴或重複回溯。
	private static final Pattern PRIVATE_KEY_LINE = Pattern.compile(
			"^-----(BEGIN|END) ((?:[A-Z][A-Z ]* )?)PRIVATE KEY-----[ \\t]*$", Pattern.MULTILINE);
	private static final Map<String, String> DNS_PROVIDERS = Map.of(
			"ali", "dns_ali", "dp", "dns_dp", "tencent", "dns_tencent", "cf", "dns_cf", "cfToken", "dns_cf",
			"gd", "dns_gd", "hw", "dns_huaweicloud", "aws", "dns_aws", "ipv64", "dns_ipv64");
	// ACME stores provider scripts and account data beside its per-certificate directories.
	private static final Set<String> ACME_SYSTEM_DIRS = Set.of("deploy", "dnsapi", "notify", "ca");

	String acmeDnsAuth = "http://auth.nginxwebui.cn";

	@Mapping("addOver")
	public JsonResult addOver(Cert cert, String[] domains, String[] types, String[] values, String cloneFrom) {
		return saveCert(cert, domains, types, values, false, cloneFrom);
	}

	public JsonResult saveApiCert(Cert cert) {
		return saveCert(cert, null, null, null, true, null);
	}

	private synchronized JsonResult saveCert(Cert cert, String[] domains, String[] types, String[] values,
			boolean requireDnsProvider, String cloneFrom) {
		Cert previous = StrUtil.isEmpty(cert.getId()) ? null : sqlHelper.findById(cert.getId(), Cert.class);
		if (previous != null) {
			keepBlankSecrets(cert);
			if (StrUtil.isEmpty(cert.getDomain())) {
				cert.setDomain(previous.getDomain());
			}
		}
		String domain = cert.getDomain();
		if (!validDomains(domain)) return renderError(m.get("certStr.domainPathInvalid"));

		if (StrUtil.isEmpty(cert.getId()) && StrUtil.isNotBlank(cloneFrom)) {
			Cert source = sqlHelper.findById(cloneFrom, Cert.class);
			if (source == null) return renderError(m.get("certStr.cloneSourceInvalid"));
			fillBlankSecrets(cert, source);
		}

		Integer type = cert.getType() == null && previous != null ? previous.getType() : cert.getType();
		if (previous != null && !Integer.valueOf(1).equals(type)) {
			keepBlankPaths(cert);
		}
		if (requireDnsProvider && (type == null || type == 0)) {
			String dnsType = cert.getDnsType() == null && previous != null ? previous.getDnsType() : cert.getDnsType();
			if (StrUtil.isEmpty(dnsType)) return renderError(m.get("certStr.error3"));
		}
		Path dir = null;
		if (Integer.valueOf(1).equals(type)) {
			dir = manualDirectory(domain);
			if (dir == null) return renderError(m.get("certStr.domainPathInvalid"));
		}
		if (certService.hasName(cert)) return renderError(m.get("certStr.nameRepetition"));

		if (dir != null) {
			String pem = cert.getPem();
			String key = cert.getKey();
			boolean pemTicket = uploadTicketService.isValid(pem);
			boolean keyTicket = uploadTicketService.isValid(key);
			File tmp = uploadTmpRoot();
			if ((!pemTicket && isUnder(tmp, pem)) || (!keyTicket && isUnder(tmp, key))) {
				return renderError(m.get("certStr.uploadInvalid"));
			}
			String finalPem = pem;
			String finalKey = key;
			if (pemTicket || keyTicket) {
				try {
					finalPem = pemTicket ? dir.resolve(new File(pem).getName()).toString() : pem;
					finalKey = keyTicket ? dir.resolve(new File(key).getName()).toString() : key;
					// SqlHelper keeps omitted columns on update. Check the pair that will actually remain.
					if (previous != null) {
						if (finalPem == null) finalPem = previous.getPem();
						if (finalKey == null) finalKey = previous.getKey();
					}
					if (StrUtil.isNotEmpty(finalPem) && StrUtil.isNotEmpty(finalKey)
							&& new File(finalPem).getCanonicalFile().equals(new File(finalKey).getCanonicalFile())) {
						return renderError(m.get("certStr.error5"));
					}
				} catch (IOException | java.nio.file.InvalidPathException e) {
					return renderError(m.get("certStr.uploadInvalid"));
				}
			}

			// 檢查最後會留下的那一對；票證檔此時還在暫存區。不合格時不移動檔案、票證仍可再用。
			String pemSource = pem == null && previous != null ? previous.getPem() : pem;
			String keySource = key == null && previous != null ? previous.getKey() : key;
			if (StrUtil.isBlank(pemSource) || StrUtil.isBlank(keySource)) {
				return renderError(m.get("commonStr.IncompleteEntry"));
			}
			if (!isPemCertificate(pemSource) || !isPemPrivateKey(keySource)) {
				return renderError(m.get("certStr.invalidPemKey"));
			}

			if (pemTicket || keyTicket) {
				try {
					List<TicketFile> files = new ArrayList<>();
					if (keyTicket) files.add(new TicketFile(key, finalKey));
					if (pemTicket) files.add(new TicketFile(pem, finalPem));
					installTickets(dir, files);
					if (pemTicket) cert.setPem(finalPem);
					if (keyTicket) cert.setKey(finalKey);
				} catch (FileAlreadyExistsException e) {
					return renderError(m.get("certStr.error5"));
				} catch (IOException | java.nio.file.InvalidPathException e) {
					return renderError(m.get("certStr.uploadInvalid"));
				}
			}

			// 计算到期时间
			if (cert.getEndTime() == null && StrUtil.isNotEmpty(cert.getPem())) {
				try (FileInputStream in = new FileInputStream(cert.getPem())) {
					CertificateFactory cf = CertificateFactory.getInstance("X.509");
					X509Certificate certFile = (X509Certificate) cf.generateCertificate(in);
					Date effDate = certFile.getNotBefore();
					Date expDate = certFile.getNotAfter();
					cert.setMakeTime(effDate.getTime());
					cert.setEndTime(expDate.getTime());
				} catch (Exception e) {
					logger.info("cannot read pem end time: {}", e.getClass().getSimpleName());
				}
			}
		}

		certService.insertOrUpdate(cert, domains, types, values);

		Cert saved = sqlHelper.findById(cert.getId(), Cert.class);
		return renderSuccess(CertView.of(saved != null ? saved : cert));
	}

	/** 編輯時把空白金鑰欄位設回 null，讓 insertOrUpdate 保留已存的舊值（非空白照原值，不 trim）。 */
	private static void keepBlankSecrets(Cert cert) {
		for (String field : CertView.SECRET_FIELDS) {
			if (StrUtil.isBlank((String) ReflectUtil.getFieldValue(cert, field))) {
				ReflectUtil.setFieldValue(cert, field, null);
			}
		}
	}

	/** 編輯不是手動上傳的憑證時，把空白的 pem、key 設回 null，讓 insertOrUpdate 保留已存的路徑（兩欄各自判斷，非空白照原值，不 trim）。 */
	private static void keepBlankPaths(Cert cert) {
		if (StrUtil.isBlank(cert.getPem())) cert.setPem(null);
		if (StrUtil.isBlank(cert.getKey())) cert.setKey(null);
	}

	/** 複製時把呼叫端留空的金鑰欄位從來源憑證帶入，金鑰不經過瀏覽器。 */
	private static void fillBlankSecrets(Cert cert, Cert source) {
		for (String field : CertView.SECRET_FIELDS) {
			if (StrUtil.isBlank((String) ReflectUtil.getFieldValue(cert, field))) {
				ReflectUtil.setFieldValue(cert, field, ReflectUtil.getFieldValue(source, field));
			}
		}
	}

	private static boolean validDomains(String domains) {
		if (domains == null) return false;
		for (String domain : domains.split(",", -1)) {
			if (domain.isEmpty() || domain.length() > 253) return false;
			String hostname = domain.startsWith("*.") ? domain.substring(2) : domain;
			for (String label : hostname.split("\\.", -1)) {
				if (!DOMAIN_LABEL.matcher(label).matches()) return false;
			}
		}
		return true;
	}

	/** 路徑是不超過 1 MiB 的一般檔案，內容是可解析的 X.509 PEM 憑證。 */
	static boolean isPemCertificate(String path) {
		try {
			byte[] content = readPemFile(path);
			if (content == null || !new String(content, StandardCharsets.ISO_8859_1).contains("-----BEGIN CERTIFICATE-----")) {
				return false;
			}
			CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(content));
			return true;
		} catch (Exception e) {
			return false;
		}
	}

	/** 路徑是不超過 1 MiB 的一般檔案，內容有一個頭尾標籤相同的 PEM 私鑰區塊。 */
	static boolean isPemPrivateKey(String path) {
		try {
			byte[] content = readPemFile(path);
			if (content == null) return false;
			String open = null;
			Matcher line = PRIVATE_KEY_LINE.matcher(new String(content, StandardCharsets.ISO_8859_1));
			while (line.find()) {
				if ("BEGIN".equals(line.group(1))) {
					open = line.group(2);
				} else if (line.group(2).equals(open)) {
					return true;
				}
			}
			return false;
		} catch (Exception e) {
			return false;
		}
	}

	/** 只讀一般檔案（裝置檔、FIFO、目錄回 null），最多讀上限加 1 byte，超過上限回 null。 */
	private static byte[] readPemFile(String path) throws IOException {
		if (StrUtil.isBlank(path)) return null;
		Path file = Path.of(path);
		if (!Files.isRegularFile(file) || Files.size(file) > PEM_MAX_BYTES) return null;
		try (InputStream in = Files.newInputStream(file)) {
			byte[] content = in.readNBytes((int) PEM_MAX_BYTES + 1);
			return content.length > PEM_MAX_BYTES ? null : content;
		}
	}

	private Path manualDirectory(String domain) {
		Path root = Path.of(homeConfig.home, "cert");
		String name = SystemTool.isWindows() ? domain.replace('*', '_') : domain;
		Path dir = root.resolve(name);
		return isManagedChild(root, dir) && (!Files.exists(root) || Files.isDirectory(root))
				&& (!Files.exists(dir) || Files.isDirectory(dir)) ? dir : null;
	}

	private static boolean isManagedChild(Path root, Path child) {
		// The home directory itself may be an alias. Below it, accept only real children.
		root = root.toAbsolutePath().normalize();
		for (Path component : child) {
			if ("..".equals(component.toString())) return false;
		}
		child = child.toAbsolutePath().normalize();
		if (!child.startsWith(root) || child.equals(root) || Files.isSymbolicLink(root)) return false;
		try {
			Path canonicalRoot = root.toFile().getCanonicalFile().toPath();
			Path expected = canonicalRoot.resolve(root.relativize(child));
			Path canonicalChild = child.toFile().getCanonicalFile().toPath();
			if (!expected.equals(canonicalChild) && !sameExistingPath(expected, canonicalChild)) return false;
			for (Path part = child; !part.equals(root); part = part.getParent()) {
				if (Files.isSymbolicLink(part)) return false;
			}
			return true;
		} catch (IOException e) {
			return false;
		}
	}

	File uploadTmpRoot() {
		return FileUtil.getTmpDir();
	}

	private static boolean isUnder(File root, String path) {
		if (StrUtil.isEmpty(path)) {
			return false;
		}
		try {
			Path parent = root.getCanonicalFile().toPath();
			Path candidate = new File(path).getCanonicalFile().toPath();
			return !candidate.equals(parent) && candidate.startsWith(parent);
		} catch (IOException e) {
			return false;
		}
	}

	private static final class TicketFile {
		final String ticket;
		final Path destination;
		Path staged;
		Path backup;
		boolean installed;

		TicketFile(String ticket, String destination) {
			this.ticket = ticket;
			this.destination = Path.of(destination);
		}
	}

	private synchronized void installTickets(Path dir, List<TicketFile> files) throws IOException {
		Files.createDirectories(dir);
		Path staging = Files.createTempDirectory(dir, ".cert-");
		Path uploads = staging.resolve("uploads");
		try {
			Files.createDirectory(uploads);
			for (TicketFile file : files) {
				if (Files.isDirectory(file.destination, LinkOption.NOFOLLOW_LINKS)) throw new IOException();
				if (!uploadTicketService.isValid(file.ticket)) throw new IOException();
				file.staged = uploads.resolve(file.destination.getFileName());
				Files.copy(Path.of(file.ticket), file.staged);
			}
			for (int i = 0; i < files.size(); i++) {
				TicketFile file = files.get(i);
				if (Files.exists(file.destination, LinkOption.NOFOLLOW_LINKS)) {
					Path backup = staging.resolve("backup-" + i);
					Files.move(file.destination, backup);
					file.backup = backup;
				}
				installStagedFile(file.staged, file.destination);
				file.installed = true;
			}
		} catch (IOException e) {
			for (TicketFile file : files) {
				try {
					if (file.backup != null) {
						Files.move(file.backup, file.destination, StandardCopyOption.REPLACE_EXISTING);
					} else if (file.installed) {
						Files.delete(file.destination);
					}
				} catch (IOException rollbackError) {
					logger.error("cannot restore certificate file");
				}
			}
			for (TicketFile file : files) deleteIfPresent(file.staged);
			deleteIfPresent(uploads);
			deleteIfPresent(staging);
			throw e;
		}
		for (TicketFile file : files) {
			deleteIfPresent(Path.of(file.ticket));
			uploadTicketService.consume(file.ticket);
			deleteIfPresent(file.backup);
		}
		deleteIfPresent(uploads);
		deleteIfPresent(staging);
	}

	void installStagedFile(Path staged, Path destination) throws IOException {
		Files.move(staged, destination);
	}

	private void deleteIfPresent(Path path) {
		if (path == null) return;
		try {
			Files.deleteIfExists(path);
		} catch (IOException e) {
			logger.warn("cannot clean up certificate file");
		}
	}

	@Mapping("setAutoRenew")
	public JsonResult setAutoRenew(Cert cert) {
		if (StrUtil.isEmpty(cert.getId()) || cert.getAutoRenew() == null) return renderError(m.get("commonStr.error"));
		sqlHelper.updateMulti(new ConditionAndWrapper().eq(Cert::getId, cert.getId()),
				new Update().set("autoRenew", cert.getAutoRenew()), Cert.class);
		return renderSuccess();
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		return renderSuccess(CertView.of(sqlHelper.findById(id, Cert.class)));
	}

	@Mapping("del")
	public synchronized JsonResult del(String id) {
		for (String certId : id.split(",")) {
			Cert cert = sqlHelper.findById(certId, Cert.class);
			sqlHelper.deleteById(certId, Cert.class);
			if (cert != null && validDomains(cert.getDomain())) {
				try {
					if (Integer.valueOf(1).equals(cert.getType())) {
						Path dir = manualDirectory(cert.getDomain());
						if (dir != null) {
							deleteManualFile(dir, cert.getPem());
							deleteManualFile(dir, cert.getKey());
						}
					} else if (isAcme(cert)) {
						deleteAcmeDirectory(cert);
					}
				} catch (InvalidPathException e) {
					// A legacy record may contain a value unsupported on this filesystem.
				}
			}
		}
		return renderSuccess();
	}

	private void deleteManualFile(Path directory, String value) {
		if (StrUtil.isEmpty(value)) return;
		try {
			Path file = Path.of(value).toAbsolutePath();
			if (directory.toAbsolutePath().normalize().equals(file.normalize().getParent())
					&& isManagedChild(directory, file) && Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
				deleteIfPresent(file);
			}
		} catch (InvalidPathException e) {
			// Skip this path independently of the other file on the record.
		}
	}

	private void deleteAcmeDirectory(Cert cert) {
		Path root = Path.of(homeConfig.home, ".acme.sh");
		String name = acmeDirectoryName(cert);
		Path dir = root.resolve(name);
		if (ACME_SYSTEM_DIRS.contains(name.toLowerCase(java.util.Locale.ROOT))
				|| !isManagedChild(root, dir) || !Files.isDirectory(dir, LinkOption.NOFOLLOW_LINKS)
				|| hasRemainingAcmeReference(dir)) return;
		try {
			// walkFileTree does not follow symbolic links by default.
			Files.walkFileTree(dir, new SimpleFileVisitor<Path>() {
				@Override
				public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
					Files.delete(file);
					return FileVisitResult.CONTINUE;
				}
				@Override
				public FileVisitResult postVisitDirectory(Path directory, IOException failure) throws IOException {
					if (failure != null) throw failure;
					Files.delete(directory);
					return FileVisitResult.CONTINUE;
				}
			});
		} catch (IOException e) {
			logger.warn("cannot clean up certificate directory");
		}
	}

	private static String acmeDirectoryName(Cert cert) {
		String domains = cert.getDomain();
		if (domains == null) return null;
		int separator = domains.indexOf(',');
		String first = separator < 0 ? domains : domains.substring(0, separator);
		return validDomains(first) ? first + ("ECC".equals(cert.getEncryption()) ? "_ecc" : "") : null;
	}

	private boolean hasRemainingAcmeReference(Path directory) {
		try {
			Path realDirectory = directory.toRealPath();
			for (Cert other : sqlHelper.findAll(Cert.class)) {
				if (isAcme(other)) {
					String name = acmeDirectoryName(other);
					if (name != null && sameExistingPath(realDirectory, directory.resolveSibling(name))) return true;
				}
				if (referencesDirectory(other.getPem(), realDirectory) || referencesDirectory(other.getKey(), realDirectory)) {
					return true;
				}
			}
			return false;
		} catch (IOException | RuntimeException e) {
			logger.warn("cannot verify remaining certificate references");
			return true;
		}
	}

	private static boolean sameExistingPath(Path path, Path candidate) throws IOException {
		try {
			return Files.isSameFile(path, candidate);
		} catch (NoSuchFileException e) {
			return false;
		}
	}

	private static boolean referencesDirectory(String value, Path directory) throws IOException {
		if (StrUtil.isEmpty(value)) return false;
		Path file = Path.of(value).toAbsolutePath();
		if (file.normalize().startsWith(directory) || file.toFile().getCanonicalFile().toPath().startsWith(directory)) return true;
		// Check the directory containing the pathname too: removing a symlink can break a stored reference.
		for (Path parent = file.getParent(); parent != null; parent = parent.getParent()) {
			if (sameExistingPath(directory, parent)) return true;
		}
		return false;
	}

	private static boolean isAcme(Cert cert) {
		return Integer.valueOf(0).equals(cert.getType()) || Integer.valueOf(2).equals(cert.getType());
	}

	@Mapping("apply")
	public JsonResult apply(String id, String type) {
		if (!SystemTool.isLinux()) return renderError(m.get("certStr.error2"));
		if (!"issue".equals(type) && !"renew".equals(type)) return renderError(m.get("commonStr.error"));
		if (!isInApply.compareAndSet(false, true)) return renderError(m.get("certStr.error4"));

		try {
			Cert cert = sqlHelper.findById(id, Cert.class);
			if (cert == null || !isAcme(cert)) return renderError(m.get("commonStr.error"));
			if (!validDomains(cert.getDomain())) return renderError(m.get("certStr.domainPathInvalid"));
			List<String> cmd = new ArrayList<>(List.of("sh", homeConfig.acmeSh));
			String[] domains = cert.getDomain().split(",");
			boolean ecc = "ECC".equals(cert.getEncryption());
			if ("issue".equals(type)) {
				cmd.addAll(List.of("--issue", "--dns"));
				if (cert.getType() == 2) {
					if (StrUtil.isEmpty(settingService.get("fulldomain"))) return renderError(m.get("certStr.error6"));
					cmd.add("dns_acmedns");
				} else {
					String provider = DNS_PROVIDERS.get(cert.getDnsType());
					if (provider == null) return renderError(m.get("commonStr.error"));
					cmd.add(provider);
				}
				for (String domain : domains) cmd.addAll(List.of("-d", domain));
				cmd.addAll(List.of("--keylength", ecc ? "ec-256" : "2048", "--server", "letsencrypt"));
			} else {
				cmd.addAll(List.of("--renew", "--force"));
				if (ecc) cmd.add("--ecc");
				cmd.addAll(List.of("-d", domains[0]));
			}

			String output = timeExeUtils.execCMD(cmd, getEnv(cert), 180_000L);
			if (!output.contains("Your cert is in")) {
				if (m.get("certStr.timeout").equals(output)) return renderError(output);
				return renderError(m.get("certStr.applyFail"));
			}
			cert.setPem(getPem(output));
			cert.setKey(getKey(output));
			cert.setMakeTime(System.currentTimeMillis());
			sqlHelper.updateById(cert);
			if ("renew".equals(type)) {
				try {
					reloadRenewedCert();
				} finally {
					// 重新載入出錯也要推：憑證已經換新，60 天內不會再續期，這次不推就沒有下一次
					pushRenewedCert(cert.getId());
				}
			} else {
				markFirstCertPending();
			}
			return renderSuccess();
		} catch (RuntimeException e) {
			return renderError(m.get("commonStr.error"));
		} finally {
			isInApply.set(false);
		}
	}

	/** 主機首次申請成功後記下來，提醒把憑證同步給備機。憑證已經拿到，這裡失敗不可以讓申請變成失敗 */
	private void markFirstCertPending() {
		try {
			HaConfig config = haService.load();
			if (config != null && "master".equals(config.role())) settingService.set("ha.firstCertPending", "true");
		} catch (RuntimeException e) {
			// 例外訊息可能帶到設定內容，只記類別名
			logger.warn("First certificate flag not saved ({})", e.getClass().getSimpleName());
		}
	}

	/** 重新載入，成功就把這次載入的憑證記成已套用。指紋在載入之前取，載入途中才改的憑證不算；整段持鎖，推送要在放開之後 */
	private void reloadRenewedCert() {
		ConfWriteLock.lock();
		try {
			String loaded = haAppliedConf.certFingerprint();
			JsonResult<?> result = confController.reload(null, null, null);
			// 重新載入失敗也回 success，要看有沒有成功的訊息
			if (result.isSuccess() && String.valueOf(result.getObj()).contains(m.get("confStr.reloadSuccess"))) {
				haAppliedConf.recordCert(loaded);
			}
		} finally {
			ConfWriteLock.unlock();
		}
	}

	/** 主機續期成功後把憑證推給備機，要等備機套用完。憑證已經拿到，這裡失敗不可以讓續期變成失敗 */
	private void pushRenewedCert(String certId) {
		try {
			HaConfig config = haService.load();
			if (config != null && "master".equals(config.role())) haSyncService.pushCertToPeer(certId);
		} catch (RuntimeException e) {
			// 例外訊息可能帶到設定內容，只記類別名
			logger.warn("Renewed certificate not pushed ({})", e.getClass().getSimpleName());
		}
	}

	private String getKey(String rs) {
		String[] lines = rs.split("\n");
		for (String line : lines) {
			if (line.contains("Your cert key is in:")) {
				return line.split("Your cert key is in:")[1].trim().replace("\\", "/").replace("//", "/");
			}
		}

		return null;
	}

	private String getPem(String rs) {
		String[] lines = rs.split("\n");
		for (String line : lines) {
			if (line.contains("And the full-chain cert is in:")) {
				return line.split("And the full-chain cert is in:")[1].trim().replace("\\", "/").replace("//", "/");
			}
		}

		return null;
	}

	String[] getEnv(Cert cert) {
		List<String> list = new ArrayList<>();
		list.add("HOME=" + homeConfig.home); // 指定acme证书存放目录

		if (cert.getType() == 0) {
			if ("ali".equals(cert.getDnsType())) {
				putEnv(list, "Ali_Key", cert.getAliKey());
				putEnv(list, "Ali_Secret", cert.getAliSecret());
			}
			if ("dp".equals(cert.getDnsType())) {
				putEnv(list, "DP_Id", cert.getDpId());
				putEnv(list, "DP_Key", cert.getDpKey());
			}
			if ("tencent".equals(cert.getDnsType())) {
				putEnv(list, "Tencent_SecretId", cert.getTencentSecretId());
				putEnv(list, "Tencent_SecretKey", cert.getTencentSecretKey());
			}
			if ("aws".equals(cert.getDnsType())) {
				putEnv(list, "AWS_ACCESS_KEY_ID", cert.getAwsAccessKeyId());
				putEnv(list, "AWS_SECRET_ACCESS_KEY", cert.getAwsSecretAccessKey());
			}
			if ("ipv64".equals(cert.getDnsType())) {
				putEnv(list, "IPv64_Token", cert.getIpv64Token());
			}
			if ("cf".equals(cert.getDnsType())) {
				putEnv(list, "CF_Email", cert.getCfEmail());
				putEnv(list, "CF_Key", cert.getCfKey());
			}
			if ("cfToken".equals(cert.getDnsType())) {
				putEnv(list, "CF_Token", cert.getCfToken());
				if (StrUtil.isNotEmpty(cert.getCfAccountId())) {
					putEnv(list, "CF_Account_ID", cert.getCfAccountId());
				}
				if (StrUtil.isNotEmpty(cert.getCfZoneId())) {
					putEnv(list, "CF_Zone_ID", cert.getCfZoneId());
				}
			}
			if ("gd".equals(cert.getDnsType())) {
				putEnv(list, "GD_Key", cert.getGdKey());
				putEnv(list, "GD_Secret", cert.getGdSecret());
			}
			if ("hw".equals(cert.getDnsType())) {
				putEnv(list, "HUAWEICLOUD_Username", cert.getHwUsername());
				putEnv(list, "HUAWEICLOUD_Password", cert.getHwPassword());
				putEnv(list, "HUAWEICLOUD_DomainName", cert.getHwDomainName());
			}
		} else if (cert.getType() == 2) {
			list.add("ACMEDNS_BASE_URL=" + acmeDnsAuth);
			putEnv(list, "ACMEDNS_USERNAME", settingService.get("username"));
			putEnv(list, "ACMEDNS_PASSWORD", settingService.get("password"));
			putEnv(list, "ACMEDNS_SUBDOMAIN", settingService.get("subdomain"));
		}

		return list.toArray(new String[] {});
	}

	/** 沒有值就不放，免得 acme.sh 拿到字串 null；空字串照舊放入。 */
	private static void putEnv(List<String> env, String name, String value) {
		if (value != null) {
			env.add(name + "=" + value);
		}
	}

	@Mapping("getTxtValue")
	public JsonResult getTxtValue(String id) {
		Cert cert = sqlHelper.findById(id, Cert.class);
		if (cert == null) return renderError(m.get("commonStr.errorInfo"));

		if (StrUtil.isEmpty(settingService.get("fulldomain"))) {
			// 从acme-dns服务器获取TXT
			try {
				String rs = postAcmeDnsRegister(acmeDnsAuth + "/register");

				JSONObject jsonObject = JSONUtil.parseObj(rs);
				settingService.set("username", jsonObject.getStr("username"));
				settingService.set("password", jsonObject.getStr("password"));
				settingService.set("fulldomain", jsonObject.getStr("fulldomain"));
				settingService.set("subdomain", jsonObject.getStr("subdomain"));

			} catch (Exception e) {
				logger.error("cannot register ACME DNS account");
				return renderError(m.get("certStr.error7"));
			}
		}

		List<CertCode> certCodes = new ArrayList<CertCode>();

		CertCode certCode = new CertCode();
		certCode.setDomain(buildDomain(cert.getDomain()));
		certCode.setType("CNAME");
		certCode.setValue(settingService.get("fulldomain"));
		certCodes.add(certCode);

		return renderSuccess(certCodes);

	}

	/** 向 ACME-DNS 註冊帳號；獨立出來供單元測試覆寫，測試不連外。 */
	String postAcmeDnsRegister(String url) {
		return HttpUtil.post(url, new HashMap<>());
	}

	private static String buildDomain(String domain) {
		domain = domain.replace("*", "");
		if (domain.startsWith(".")) {
			domain = domain.substring(1);
		}

		return "_acme-challenge." + domain;
	}

	@Mapping("download")
	public DownloadedFile download(String id) throws IOException {
		Cert cert = sqlHelper.findById(id, Cert.class);
		if (cert == null || !isPemCertificate(cert.getPem()) || !isPemPrivateKey(cert.getKey())) {
			return downloadNotFound();
		}

		// 在記憶體裡打包：不建暫存檔或目錄、不碰 <home>/temp，同時下載或設定檢查刪掉 temp 都不受影響。
		// 兩檔同名時 putNextEntry 丟 ZipException，由下面的 catch 回 404。
		Path pem = Path.of(cert.getPem());
		Path key = Path.of(cert.getKey());
		try {
			ByteArrayOutputStream buffer = new ByteArrayOutputStream();
			try (ZipOutputStream zip = new ZipOutputStream(buffer)) {
				for (Path source : List.of(pem, key)) {
					zip.putNextEntry(new ZipEntry(source.getFileName().toString()));
					zip.write(Files.readAllBytes(source));
					zip.closeEntry();
				}
			}
			return new DownloadedFile("application/octet-stream", new ByteArrayInputStream(buffer.toByteArray()), "cert.zip");
		} catch (IOException | RuntimeException e) {
			logger.warn("cannot pack certificate files: {}", e.getClass().getSimpleName());
			return downloadNotFound();
		}
	}

	private static DownloadedFile downloadNotFound() {
		Context context = Context.current();
		if (context != null) context.status(404);
		return null;
	}
}
